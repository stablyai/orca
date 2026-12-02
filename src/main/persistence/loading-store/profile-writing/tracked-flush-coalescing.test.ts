import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import { createAutomationRunWriter } from '../../../automations/run-history/run-writer'
import { fixture } from './profile-state-delayed-authority-fixture'
import { WorkspaceSessionSaveBaseline } from './workspace-session-save-baseline'
import { serializeMemoizedWorktreeMetaEntry } from './worktree-meta-entry-serialization-cache'

let appDir = ''

afterEach(() => {
  if (appDir) {
    rmSync(appDir, { recursive: true, force: true })
    appDir = ''
  }
})

describe('tracked flush coalescing', () => {
  it('keeps run-writer createRun and commitRun on selective automation patches without escalating to complete saves', async () => {
    appDir = mkdtempSync(join(tmpdir(), 'orca-tracked-flush-'))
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
      dtstart: Date.now(),
      enabled: true
    })
    await store.flushPendingOrThrowAsync()

    authority.captures.length = 0
    authority.patchCaptures.length = 0
    const writer = createAutomationRunWriter(store, null)
    const run = await writer.createRun(automation, Date.now(), 'manual')

    const wholeDomains = authority.captures.flat().map(({ domain }) => domain)
    expect(wholeDomains).not.toContain('worktreeMeta')
    expect(wholeDomains).not.toContain('settings')

    authority.captures.length = 0
    await writer.commitRun({
      runId: run.id,
      status: 'completed'
    })
    const commitWholeDomains = authority.captures.flat().map(({ domain }) => domain)
    expect(commitWholeDomains).not.toContain('worktreeMeta')
    expect(commitWholeDomains).not.toContain('settings')
  })

  it('preserves complete-save escalation when an explicit flush coalesces with a dirty tracked domain', async () => {
    appDir = mkdtempSync(join(tmpdir(), 'orca-explicit-flush-'))
    installFakeAppEnvironment({ getPath: () => appDir })
    const { store, authority } = await fixture()
    await store.flushPendingOrThrowAsync()

    authority.captures.length = 0
    // Dirty a tracked domain AND mutate settings through its getter without scheduleSave('settings').
    store.setWorktreeMeta(hostWorktreeTarget({ id: 'repo-1::/tmp/wt-1', hostId: 'local' }), {
      comment: 'tracked-edit'
    })
    store.getSettings().terminalFontSize = 19

    // Coalescing a tracked flush with an explicit flush must escalate so the getter-only settings edit persists.
    await Promise.all([
      store.flushPendingOrThrowAsync({ drainToStableGeneration: false, trackedOnly: true }),
      store.flushPendingOrThrowAsync({ drainToStableGeneration: false })
    ])
    const domains = authority.captures.flat().map(({ domain }) => domain)
    expect(domains).toContain('settings')
  })
})

describe('baseline-owned worktreeMetaJsonCache', () => {
  it('drops cached row JSON when baseline.clear() runs so post-clear saves never write stale values', () => {
    const baseline = new WorkspaceSessionSaveBaseline()
    const row: WorktreeMeta = {
      displayName: 'alpha',
      comment: 'initial',
      hostId: 'ssh:old-host',
      isArchived: false,
      isPinned: false,
      isUnread: false,
      sortOrder: 0,
      lastActivityAt: 1,
      linkedIssue: null,
      linkedPR: null,
      linkedLinearIssue: null
    }

    const first = serializeMemoizedWorktreeMetaEntry(
      baseline.worktreeMetaJsonCache,
      'repo::/wt',
      row,
      false
    )
    expect(first).toContain('ssh:old-host')
    expect(first).not.toContain('isArchived')

    // Simulate an in-place edit followed by baseline.clear() (e.g. SSH target reassignment).
    row.hostId = 'ssh:new-host'
    baseline.clear()

    const afterClear = serializeMemoizedWorktreeMetaEntry(
      baseline.worktreeMetaJsonCache,
      'repo::/wt',
      row,
      false
    )
    expect(afterClear).toContain('ssh:new-host')
    expect(afterClear).not.toContain('ssh:old-host')

    // Without baseline.clear(), in-place mutation throws loudly under verification.
    row.comment = 'mutated-without-clear'
    expect(() =>
      serializeMemoizedWorktreeMetaEntry(baseline.worktreeMetaJsonCache, 'repo::/wt', row, true)
    ).toThrow(/edited in place/)

    // Proxy entries return null so the caller falls back to whole-domain replacement.
    const proxied = new Proxy({ displayName: 'beta' }, {})
    expect(
      serializeMemoizedWorktreeMetaEntry(
        baseline.worktreeMetaJsonCache,
        'repo::/proxy',
        proxied,
        false
      )
    ).toBeNull()
  })
})
