// Perf contract: every automation run write flushed immediately, and two of those flushes landing in one
// batch escalated to a complete save that re-serialized the whole profile, worktree metadata included,
// on main (PR #54724).

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import { createAutomationRunWriter } from '../../../automations/run-history/run-writer'
import { fixture } from './profile-state-delayed-authority-fixture'

const NOW = 1_700_000_000_000

let appDir = ''
afterEach(() => {
  vi.useRealTimers()
  rmSync(appDir, { recursive: true, force: true })
})

it('saves a created and a committed automation run without re-saving the rest of the profile', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  appDir = mkdtempSync(join(tmpdir(), 'orca-tracked-flush-perf-'))
  installFakeAppEnvironment({ getPath: () => appDir })
  const { store, authority } = await fixture()
  store.addRepo({
    id: 'repo-1',
    path: '/tmp/repo-1',
    displayName: 'Repo 1',
    badgeColor: '#000000',
    addedAt: 1
  })
  store.setWorktreeMeta(hostWorktreeTarget({ id: 'repo-1::/tmp/wt-1', hostId: 'local' }), {
    comment: 'existing'
  })
  const automation = store.createAutomation({
    name: 'Nightly check',
    prompt: 'Check status',
    agentId: 'claude',
    projectId: 'repo-1',
    workspaceMode: 'existing',
    workspaceId: 'repo-1::/tmp/wt-1',
    timezone: 'UTC',
    rrule: 'FREQ=DAILY',
    dtstart: NOW,
    enabled: true
  })
  await store.flushPendingOrThrowAsync()

  const wholeDomains = () =>
    authority.captures
      .flat()
      .map(({ domain }) => domain)
      .sort()

  authority.captures.length = 0
  const writer = createAutomationRunWriter(store, null)
  const run = await writer.createRun(automation, NOW, 'manual')
  expect(wholeDomains()).toEqual(['automations', 'featureInteractionTelemetryBuckets', 'ui'])

  authority.captures.length = 0
  await writer.commitRun({ runId: run.id, status: 'completed' })
  expect(wholeDomains()).toEqual(['automations'])
})
