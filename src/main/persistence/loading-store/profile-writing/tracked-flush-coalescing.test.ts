import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { hostWorktreeTarget } from '#shared/worktree/host-qualified-identity'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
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

  it('saves what a person changed without the timer, all later changes in one save after the running one', async () => {
    appDir = mkdtempSync(join(tmpdir(), 'orca-user-change-'))
    installFakeAppEnvironment({ getPath: () => appDir })
    const { store, authority, readState } = await fixture()
    store.parts.scheduling.saveUserChangesAtOnce()
    await store.flushPendingOrThrowAsync()
    authority.captures.length = 0

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const running = authority.pause()
      store.updateSettings({ terminalFontSize: 20 })
      await running.started.promise
      for (let size = 21; size <= 40; size += 1) {
        store.updateSettings({ terminalFontSize: size })
        store.updateUI({ sidebarWidth: 300 + size })
      }
      running.finish.resolve()
      await store.parts.scheduling.waitForPendingWrite()

      expect(readState().settings.terminalFontSize).toBe(40)
      expect(readState().ui.sidebarWidth).toBe(340)
      expect(authority.captures).toHaveLength(2)

      store.updateUI({ windowBounds: { x: 0, y: 0, width: 900, height: 700 } })
      await store.parts.scheduling.waitForPendingWrite()
      expect(authority.captures).toHaveLength(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it("tries a failing disk once more at most, whatever layout or window changes come between a person's changes", async () => {
    appDir = mkdtempSync(join(tmpdir(), 'orca-user-change-'))
    installFakeAppEnvironment({ getPath: () => appDir })
    const { store, authority, readState } = await fixture()
    const { scheduling } = store.parts
    scheduling.saveUserChangesAtOnce()
    await store.flushPendingOrThrowAsync()
    authority.captures.length = 0

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const running = authority.pause()
      store.updateUI({ sidebarWidth: 300 })
      await running.started.promise
      for (let width = 301; width <= 310; width += 1) {
        await store.runDurableMutation(() => ({ value: null, persist: true }), {
          writeBehind: true
        })
        store.updateUI({ sidebarWidth: width })
      }
      authority.setFailAllWrites(true)
      running.finish.resolve()
      await scheduling.waitForPendingWrite()
      expect(authority.captures).toHaveLength(2)

      authority.setFailAllWrites(false)
      await store.flushPendingOrThrowAsync()
      authority.captures.length = 0
      const failing = authority.pause()
      store.updateUI({ sidebarWidth: 400 })
      await failing.started.promise
      // Its ordinary timer is armed when the save fails, so no retry timer is.
      store.updateUI({ windowBounds: { x: 0, y: 0, width: 900, height: 700 } })
      authority.setFailAllWrites(true)
      failing.finish.resolve()
      await scheduling.waitForPendingWrite()
      store.updateUI({ sidebarWidth: 401 })
      await scheduling.waitForPendingWrite()
      expect(authority.captures).toHaveLength(1)

      authority.setFailAllWrites(false)
      vi.runOnlyPendingTimers()
      await scheduling.waitForPendingWrite()
      expect(readState().ui.sidebarWidth).toBe(401)
    } finally {
      vi.useRealTimers()
    }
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
