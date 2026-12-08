import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import {
  readLayoutFallbackCounter,
  resetLayoutFallbackCounters
} from '../../../../shared/workspace-layout/layout-fallback-counters'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import { buildProfileStateCutoverFixture } from '../../profile-state-cutover-fixture'
import { createRendererShutdownCheckpointService } from '../../../core-desktop/renderer-shutdown-checkpoint-service'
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
      const parsed: PersistedState = JSON.parse(reader.readSerializedState() ?? '{}')
      return parsed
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
      await vi.waitFor(() => {
        expect(readLayoutFallbackCounter('save_baseline.in_place_mismatch')).toBe(1)
      })
      await store.waitForPendingWrite()

      expect(readDiskState().workspaceSession.tabsByWorktree[wtKey]).toEqual([injectedTab])
    }
  )

  it.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
    'detects in-entry field mutation (tab.title = ...) on the idle walk and writes repaired entries to disk',
    async () => {
      resetLayoutFallbackCounters()
      const { store, readDiskState } = await createHealStore({
        verifyMode: 'heal',
        auditEveryNSaves: 100,
        idleAuditMs: 40
      })

      const wtKey = 'repo-1::/tmp/in-entry-title'
      const initialTab = {
        id: 'tab-orig',
        ptyId: null,
        worktreeId: wtKey,
        title: 'Original Title',
        customTitle: null,
        color: null,
        sortOrder: 0,
        createdAt: 1000
      }
      store.setWorkspaceSession({
        ...store.getWorkspaceSession(),
        tabsByWorktree: {
          ...store.getWorkspaceSession().tabsByWorktree,
          [wtKey]: [initialTab]
        }
      })
      await store.flushPendingOrThrowAsync({ trackedOnly: true })
      expect(readDiskState().workspaceSession.tabsByWorktree[wtKey]).toEqual([initialTab])

      // Mutate a nested field inside an existing tab entry without replacing outer containers.
      store.getWorkspaceSession().tabsByWorktree[wtKey]![0]!.title = 'Mutated In Place'
      expect(readDiskState().workspaceSession.tabsByWorktree[wtKey]?.[0]?.title).toBe(
        'Original Title'
      )

      await vi.waitFor(() => {
        expect(readLayoutFallbackCounter('save_baseline.in_place_mismatch')).toBe(1)
      })
      await store.waitForPendingWrite()
      expect(readDiskState().workspaceSession.tabsByWorktree[wtKey]?.[0]?.title).toBe(
        'Mutated In Place'
      )
    }
  )

  it.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
    'detects in-entry array mutation (tabs.push) on the idle walk and writes repaired entries to disk',
    async () => {
      resetLayoutFallbackCounters()
      const { store, readDiskState } = await createHealStore({
        verifyMode: 'heal',
        auditEveryNSaves: 100,
        idleAuditMs: 40
      })

      const wtKey = 'repo-1::/tmp/in-entry-push'
      const initialTab = {
        id: 'tab-orig',
        ptyId: null,
        worktreeId: wtKey,
        title: 'Initial Tab',
        customTitle: null,
        color: null,
        sortOrder: 0,
        createdAt: 1000
      }
      store.setWorkspaceSession({
        ...store.getWorkspaceSession(),
        tabsByWorktree: {
          ...store.getWorkspaceSession().tabsByWorktree,
          [wtKey]: [initialTab]
        }
      })
      await store.flushPendingOrThrowAsync({ trackedOnly: true })
      expect(readDiskState().workspaceSession.tabsByWorktree[wtKey]).toEqual([initialTab])

      // Push a new tab into the acknowledged array in place without replacing outer containers.
      const pushedTab = {
        ...initialTab,
        id: 'tab-pushed',
        title: 'Pushed In Place',
        sortOrder: 1,
        createdAt: 2000
      }
      store.getWorkspaceSession().tabsByWorktree[wtKey]!.push(pushedTab)
      expect(readDiskState().workspaceSession.tabsByWorktree[wtKey]).toHaveLength(1)

      await vi.waitFor(() => {
        expect(readLayoutFallbackCounter('save_baseline.in_place_mismatch')).toBe(1)
      })
      await store.waitForPendingWrite()
      expect(readDiskState().workspaceSession.tabsByWorktree[wtKey]).toEqual([
        initialTab,
        pushedTab
      ])
    }
  )

  it.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
    'reseeds skipped entry hashes after an aborted quit so later in-place edits are still caught',
    async () => {
      resetLayoutFallbackCounters()
      const { store, readDiskState } = await createHealStore({
        verifyMode: 'heal',
        auditEveryNSaves: 100,
        idleAuditMs: 40
      })

      store.setWorkspaceSession({
        ...store.getWorkspaceSession(),
        activeWorktreeIdsOnShutdown: ['wt-before-quit']
      })
      await store.flushPendingOrThrowAsync({ trackedOnly: true })
      expect(readDiskState().workspaceSession.activeWorktreeIdsOnShutdown).toEqual([
        'wt-before-quit'
      ])

      // Simulate before-quit + renderer shutdown checkpoint staging fresh cloned entries (skipping hashing).
      store.suspendSaveBaselineHashingForQuit()
      const clonedSession = structuredClone(store.getWorkspaceSession())
      clonedSession.activeWorktreeIdsOnShutdown = ['wt-staged-during-quit']
      const checkpoints = createRendererShutdownCheckpointService(store)
      const stageResult = checkpoints.stage({
        sessions: [{ state: clonedSession }],
        ui: {}
      })
      expect(stageResult.staged).toEqual({ ok: true })
      expect(await stageResult.durable).toEqual({ ok: true })
      expect(readDiskState().workspaceSession.activeWorktreeIdsOnShutdown).toEqual([
        'wt-staged-during-quit'
      ])

      // Abort quit: baseline hash state must be marked stale and reseeded in slices before idle auditing.
      store.resumeSaveBaselineHashingAfterQuitAborted()

      // Mutate the staged leaf array in place once the initial seed slice completes.
      store.getWorkspaceSession().activeWorktreeIdsOnShutdown!.push('wt-mutated-after-abort')
      expect(readDiskState().workspaceSession.activeWorktreeIdsOnShutdown).toEqual([
        'wt-staged-during-quit'
      ])

      await vi.waitFor(() => {
        expect(readLayoutFallbackCounter('save_baseline.in_place_mismatch')).toBe(1)
      })
      await store.waitForPendingWrite()
      expect(readDiskState().workspaceSession.activeWorktreeIdsOnShutdown).toEqual([
        'wt-staged-during-quit',
        'wt-mutated-after-abort'
      ])
    }
  )

  it.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
    'carries forward untouched sibling hashes across a skipped quit save so an in-place edit during quit is still caught after abort',
    async () => {
      resetLayoutFallbackCounters()
      const { store, readDiskState } = await createHealStore({
        verifyMode: 'heal',
        auditEveryNSaves: 100,
        idleAuditMs: 40
      })

      const wtReplaced = 'repo-1::/tmp/aborted-quit-replaced'
      const wtSibling = 'repo-1::/tmp/aborted-quit-sibling'
      const replacedTab = {
        id: 'tab-replaced',
        ptyId: null,
        worktreeId: wtReplaced,
        title: 'Replaced Before Quit',
        customTitle: null,
        color: null,
        sortOrder: 0,
        createdAt: 1000
      }
      const siblingTab = {
        id: 'tab-sibling',
        ptyId: null,
        worktreeId: wtSibling,
        title: 'Sibling Before Quit',
        customTitle: null,
        color: null,
        sortOrder: 0,
        createdAt: 1001
      }
      store.setWorkspaceSession({
        ...store.getWorkspaceSession(),
        tabsByWorktree: {
          ...store.getWorkspaceSession().tabsByWorktree,
          [wtReplaced]: [replacedTab],
          [wtSibling]: [siblingTab]
        }
      })
      await store.flushPendingOrThrowAsync({ trackedOnly: true })
      expect(readDiskState().workspaceSession.tabsByWorktree[wtSibling]?.[0]?.title).toBe(
        'Sibling Before Quit'
      )

      // Replace one entry via COW while quit is suspended; tabsByWorktree is replaced, wtSibling keeps its reference.
      store.suspendSaveBaselineHashingForQuit()
      const current = store.getWorkspaceSession()
      store.setWorkspaceSession({
        ...current,
        tabsByWorktree: {
          ...current.tabsByWorktree,
          [wtReplaced]: [{ ...replacedTab, title: 'Replaced During Quit' }]
        }
      })
      await store.flushPendingOrThrowAsync({ trackedOnly: true })

      // Mutate the untouched sibling in place before quit is aborted and reseeding runs.
      store.getWorkspaceSession().tabsByWorktree[wtSibling]![0]!.title =
        'Sibling Mutated During Quit'
      expect(readDiskState().workspaceSession.tabsByWorktree[wtSibling]?.[0]?.title).toBe(
        'Sibling Before Quit'
      )

      // Abort quit: carried-forward hash must keep the seeder from absorbing the in-place edit.
      store.resumeSaveBaselineHashingAfterQuitAborted()

      await vi.waitFor(() => {
        expect(readLayoutFallbackCounter('save_baseline.in_place_mismatch')).toBe(1)
      })
      await store.waitForPendingWrite()
      expect(readDiskState().workspaceSession.tabsByWorktree[wtSibling]?.[0]?.title).toBe(
        'Sibling Mutated During Quit'
      )
    }
  )

  it.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
    'audits each domain on its own per-domain save counter so multi-domain cadence never starves a domain',
    () => {
      resetLayoutFallbackCounters()
      const baseline = new WorkspaceSessionSaveBaseline({
        verifyMode: 'heal',
        auditEveryNSaves: 2
      })
      const wsTabs: Record<string, unknown> = { 'wt-1': [{ id: 't1' }] }
      const workspaceSession = { tabsByWorktree: wsTabs }
      const remoteWorkspaces: Record<string, unknown> = { 'wt-r1': { activeTabId: 'rt1' } }
      const remoteLayoutSnapshots = { env1: { workspaces: remoteWorkspaces } }

      // Acknowledge both domains.
      const wsInit = baseline.capture('workspaceSession', workspaceSession, 'whole')
      const remoteInit = baseline.capture('remoteLayoutSnapshots', remoteLayoutSnapshots, 'whole')
      baseline.acknowledge([wsInit.candidate, remoteInit.candidate])

      // Inject an in-place container edit on workspaceSession.
      wsTabs['wt-2'] = [{ id: 't2' }]

      // Save 1 on workspaceSession (count=1) then save 1 on remoteLayoutSnapshots (count=1).
      // A shared counter would audit remoteLayoutSnapshots on save 2 and starve workspaceSession forever.
      const wsSave1 = baseline.capture('workspaceSession', workspaceSession, 'patch')
      expect(wsSave1.patch).toBeDefined()
      baseline.acknowledge([wsSave1.candidate])

      const remoteSave1 = baseline.capture('remoteLayoutSnapshots', remoteLayoutSnapshots, 'patch')
      expect(remoteSave1.patch).toBeDefined()
      baseline.acknowledge([remoteSave1.candidate])
      expect(readLayoutFallbackCounter('save_baseline.in_place_mismatch')).toBe(0)

      // Save 2 on workspaceSession hits workspaceSession's own N=2 audit and self-heals!
      const wsSave2 = baseline.capture('workspaceSession', workspaceSession, 'patch')
      expect(wsSave2.patch).toBeUndefined()
      expect(readLayoutFallbackCounter('save_baseline.in_place_mismatch')).toBe(1)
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
