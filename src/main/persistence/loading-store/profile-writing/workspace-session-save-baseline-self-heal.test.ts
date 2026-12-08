import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import {
  readLayoutFallbackCounter,
  resetLayoutFallbackCounters
} from '../../../../shared/workspace-layout/layout-fallback-counters'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import { buildProfileStateCutoverFixture } from '../../profile-state-cutover-fixture'
import { ProfileStateSqliteAuthority } from '../../profile-state/profile-state-sqlite-authority'
import { Store } from '../store'
import { DelayedAuthority } from './profile-state-delayed-authority-fixture'
import { WorkspaceSessionSaveBaseline } from './workspace-session-save-baseline'

const cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup()
  }
  resetLayoutFallbackCounters()
})

async function createHealStore(saveBaselineOptions: {
  verifyMode: 'heal' | 'throw'
  auditEveryNSaves?: number
  idleAuditMs?: number
}) {
  const appDir = mkdtempSync(join(tmpdir(), 'orca-baseline-heal-app-'))
  const directory = mkdtempSync(join(tmpdir(), 'orca-baseline-heal-'))
  installFakeAppEnvironment({ getPath: () => appDir })
  const dbPath = join(directory, 'profile-state.db')
  const inner = new ProfileStateSqliteAuthority(dbPath, 'heal-test')
  const initial = buildProfileStateCutoverFixture(directory)
  inner.writeSerializedState(Buffer.from(JSON.stringify(initial)))
  const authority = new DelayedAuthority(inner)
  const store = new Store({
    dataFile: join(directory, 'orca-data.json'),
    profileStateAuthority: authority,
    saveBaselineOptions
  })
  cleanups.push(async () => {
    await store.freezeWritesAsync()
    rmSync(directory, { recursive: true, force: true })
    rmSync(appDir, { recursive: true, force: true })
  })
  await store.flushPendingOrThrowAsync()
  const readDiskState = (): PersistedState => {
    const reader = new ProfileStateSqliteAuthority(dbPath, 'heal-test')
    try {
      return JSON.parse(reader.readSerializedState() ?? '{}') as PersistedState
    } finally {
      reader.close()
    }
  }
  return { store, authority, readDiskState }
}

describe('WorkspaceSessionSaveBaseline self-healing (H1)', () => {
  it.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
    'detects an in-place container edit on the Nth save, counts it, clears baseline, and writes the right data to disk',
    async () => {
      resetLayoutFallbackCounters()
      const { store, authority, readDiskState } = await createHealStore({
        verifyMode: 'heal',
        auditEveryNSaves: 3,
        idleAuditMs: 60_000
      })

      // Seed a baseline entry via normal save.
      const session = store.getWorkspaceSession()
      const wtKey = 'repo-1::/tmp/injected-periodic'
      const injectedTab = {
        id: 'tab-injected-periodic',
        ptyId: null,
        worktreeId: wtKey,
        title: 'Injected Periodic',
        customTitle: null,
        color: null,
        sortOrder: 0,
        createdAt: 1234
      }

      // Inject an in-place container mutation on the acknowledged session container.
      session.tabsByWorktree[wtKey] = [injectedTab]

      // Trigger saves #1 and #2 (before N=3): reuse skips the in-place edit without throwing.
      const markSessionDirty = async () => {
        await store.runDurableMutation(() => {
          const prev = store.getSettings().terminalFontSize
          store.updateSettings({ terminalFontSize: prev === 14 ? 15 : 14 })
          // Mark workspaceSession dirty without replacing the container reference.
          store.setWorkspaceSession(session)
          return { value: undefined }
        })
      }

      await markSessionDirty()
      await markSessionDirty()
      expect(readLayoutFallbackCounter('save_baseline.in_place_mismatch')).toBe(0)
      expect(readDiskState().workspaceSession.tabsByWorktree[wtKey]).toBeUndefined()

      // Save #3 hits the 1-in-3 periodic audit: counts mismatch, clears baseline, writes domain whole.
      authority.captures.length = 0
      await markSessionDirty()
      expect(readLayoutFallbackCounter('save_baseline.in_place_mismatch')).toBe(1)
      expect(authority.captures.flat().map((entry) => entry.domain)).toContain('workspaceSession')
      expect(readDiskState().workspaceSession.tabsByWorktree[wtKey]).toEqual([injectedTab])

      // Subsequent copy-on-write edits patch cleanly with no further mismatches.
      const nextWt = 'repo-1::/tmp/clean-cow'
      const cowTab = { ...injectedTab, id: 'tab-clean-cow', worktreeId: nextWt }
      store.setWorkspaceSession({
        ...store.getWorkspaceSession(),
        tabsByWorktree: {
          ...store.getWorkspaceSession().tabsByWorktree,
          [nextWt]: [cowTab]
        }
      })
      await store.flushPendingOrThrowAsync({ trackedOnly: true })
      expect(readLayoutFallbackCounter('save_baseline.in_place_mismatch')).toBe(1)
      expect(readDiskState().workspaceSession.tabsByWorktree[nextWt]).toEqual([cowTab])
    }
  )

  it.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
    'detects an in-place container edit on the idle timer and writes the repaired domain to disk without another save',
    async () => {
      resetLayoutFallbackCounters()
      const { store, readDiskState } = await createHealStore({
        verifyMode: 'heal',
        auditEveryNSaves: 100,
        idleAuditMs: 25
      })

      // Inject an in-place container edit while idle after the initial write acknowledged.
      const session = store.getWorkspaceSession()
      const wtKey = 'repo-1::/tmp/injected-idle'
      const injectedTab = {
        id: 'tab-injected-idle',
        ptyId: null,
        worktreeId: wtKey,
        title: 'Injected Idle',
        customTitle: null,
        color: null,
        sortOrder: 0,
        createdAt: 5678
      }
      session.tabsByWorktree[wtKey] = [injectedTab]
      expect(readDiskState().workspaceSession.tabsByWorktree[wtKey]).toBeUndefined()

      // Wait for the idle audit timer to fire and flush the repaired whole save to SQLite.
      const deadline = Date.now() + 2_000
      while (
        readLayoutFallbackCounter('save_baseline.in_place_mismatch') === 0 &&
        Date.now() < deadline
      ) {
        await new Promise((resolve) => setTimeout(resolve, 15))
      }
      await store.waitForPendingWrite()

      expect(readLayoutFallbackCounter('save_baseline.in_place_mismatch')).toBe(1)
      expect(readDiskState().workspaceSession.tabsByWorktree[wtKey]).toEqual([injectedTab])
    }
  )

  it.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
    'keeps test/e2e default mode throwing loudly on in-place container edits',
    () => {
      const baseline = new WorkspaceSessionSaveBaseline()
      const tabsByWorktree: Record<string, unknown> = { 'wt-1': [{ id: 't1' }] }
      const session = { tabsByWorktree }

      const first = baseline.capture('workspaceSession', session, 'whole')
      baseline.acknowledge([first.candidate])

      // Edit reused container in place.
      tabsByWorktree['wt-2'] = [{ id: 't2' }]
      expect(() => baseline.capture('workspaceSession', session, 'patch')).toThrow(
        /edited in place/
      )
    }
  )

  it.runIf(!ORCA_LAYOUT_OWNER_IS_MAIN)(
    'keeps switch-off audit inert without recording mismatches',
    () => {
      resetLayoutFallbackCounters()
      const baseline = new WorkspaceSessionSaveBaseline({ verifyMode: 'heal', auditEveryNSaves: 1 })
      const tabsByWorktree: Record<string, unknown> = { 'wt-1': [{ id: 't1' }] }
      const session = { tabsByWorktree }
      const first = baseline.capture('workspaceSession', session, 'whole')
      baseline.acknowledge([first.candidate])
      tabsByWorktree['wt-2'] = [{ id: 't2' }]
      expect(baseline.auditAcknowledged()).toEqual([])
      expect(readLayoutFallbackCounter('save_baseline.in_place_mismatch')).toBe(0)
    }
  )
})
