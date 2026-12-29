import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import {
  compareStates,
  createState,
  formatSummary,
  resolveRevisions,
  selectSources,
  validateConfig,
} from '../scripts/project-revisions.mjs';

const config = {
  version: 1,
  sources: [
    { id: 'aidata', repository: 'doublemoreart-dotcom/aidata', ref: 'main' },
    { id: 'sporttech', repository: 'doublemoreart-dotcom/sporttech', ref: 'gh-pages' },
  ],
};

const revisions = {
  aidata: '1111111111111111111111111111111111111111',
  sporttech: '2222222222222222222222222222222222222222',
};

test('source config rejects duplicate or unsafe entries', () => {
  assert.deepEqual(validateConfig(structuredClone(config)), config);
  assert.throws(() => validateConfig({ version: 1, sources: [...config.sources, config.sources[0]] }), /Duplicate/);
  assert.throws(() => validateConfig({ version: 1, sources: [{ id: '../bad', repository: 'owner/repo', ref: 'main' }] }), /Invalid source id/);
  assert.throws(() => validateConfig({ version: 1, sources: [{ id: 'good', repository: 'https:\/\/example.com/repo', ref: 'main' }] }), /Invalid repository/);
});

test('state comparison detects only source or configuration changes', () => {
  const current = createState(config, revisions);
  assert.deepEqual(compareStates(current, current), []);

  const previous = structuredClone(current);
  previous.sources.aidata.sha = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  assert.deepEqual(compareStates(previous, current), [{
    id: 'aidata',
    status: 'revision',
    before: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    after: revisions.aidata,
  }]);

  previous.sources.aidata = { repository: 'owner/old', ref: 'main', sha: revisions.aidata };
  assert.equal(compareStates(previous, current)[0].status, 'configuration');
});

test('project selection resolves only validated configured sources', () => {
  assert.deepEqual(
    selectSources(config, 'sporttech').map(source => source.id),
    ['sporttech'],
  );
  assert.deepEqual(
    selectSources(config, 'sporttech,aidata').map(source => source.id),
    ['sporttech', 'aidata'],
  );
  assert.throws(() => selectSources(config, 'unknown'), /Unknown project selection/);
  assert.throws(() => selectSources(config, 'aidata,aidata'), /Duplicate project selection/);
  assert.throws(() => selectSources(config, ''), /comma-separated list/);
});

test('summary exposes every revision and whether an update is needed', () => {
  const current = createState(config, revisions);
  const changes = compareStates({ version: 1, sources: {} }, current);
  const summary = formatSummary(config, current, changes);
  assert.match(summary, /Project source revisions/);
  assert.match(summary, /\| aidata \| `main` \| `1111111` \| Update \|/);
  assert.match(summary, /\| sporttech \| `gh-pages` \| `2222222` \| Update \|/);
});

test('an unavailable source keeps its published revision without blocking others', () => {
  const previous = createState(config, revisions);
  const updated = '3333333333333333333333333333333333333333';
  const resolved = resolveRevisions(config, previous, {
    aidata: { sha: updated },
    sporttech: { error: 'Repository not found.' },
  });
  assert.deepEqual(resolved.revisions, { aidata: updated, sporttech: revisions.sporttech });
  assert.deepEqual(resolved.unavailable, [{ id: 'sporttech', reason: 'Repository not found.' }]);

  const current = createState(config, resolved.revisions);
  const changes = compareStates(previous, current);
  assert.deepEqual(changes.map(change => change.id), ['aidata']);
  const summary = formatSummary(config, current, changes, false, resolved.unavailable);
  assert.match(summary, /\| aidata \| `main` \| `3333333` \| Update \|/);
  assert.match(summary, /\| sporttech \| `gh-pages` \| `2222222` \| Skipped \(source unavailable\) \|/);
});

test('unavailable sources still fail when nothing can be kept or read', () => {
  const previous = createState(config, revisions);
  const failed = { error: 'Repository not found.' };
  assert.throws(
    () => resolveRevisions(config, { version: 1, sources: {} }, { aidata: { sha: revisions.aidata }, sporttech: failed }),
    /no published revision to keep/,
  );
  assert.throws(
    () => resolveRevisions(config, previous, { aidata: failed, sporttech: failed }),
    /Unable to read any project source/,
  );
});

test('sync workflow skips expensive work when revisions are current', async () => {
  const workflow = await readFile(new URL('../.github/workflows/sync-projects.yml', import.meta.url), 'utf8');
  assert.match(workflow, /force_sync:/);
  assert.match(workflow, /project-revisions\.mjs check config\/project-sources\.json \.project-sync-state\.json/);
  assert.match(workflow, /project-revisions\.mjs checkout config\/project-sources\.json \.\.\/sources "\$\{\{ steps\.revisions\.outputs\.changed_projects \}\}"/);
  assert.match(workflow, /actions\/setup-node@v6/);
  assert.match(workflow, /contains\(steps\.revisions\.outputs\.changed_projects, 'taiwan-food-safety'\)/);
  assert.match(workflow, /sync-projects\.sh \.\.\/sources \. "\$\{\{ steps\.revisions\.outputs\.changed_projects \}\}"/);
  assert.match(workflow, /project-revisions\.mjs capture config\/project-sources\.json \.\.\/sources \.project-sync-state\.json "\$\{\{ steps\.revisions\.outputs\.changed_projects \}\}"/);
  assert.ok(
    workflow.match(/if: steps\.revisions\.outputs\.changed == 'true'/g)?.length >= 5,
    'all expensive sync steps should depend on source changes',
  );
  assert.match(workflow, /git add \.project-sync-state\.json/);
  assert.match(workflow, /git add -- "\$\{project_paths\[@\]\}"/);
});
