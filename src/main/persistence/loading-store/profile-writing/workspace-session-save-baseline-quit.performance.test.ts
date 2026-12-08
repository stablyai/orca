// Perf contract: PR #61035 added synchronous structuralEntryHash / hashValue / mixInt leaf hashing
// inside WorkspaceSessionSaveBaseline.capture -> diffSavedNodes, which regressed quit's longest
// main-thread stall from 147 ms to 244 ms (100-219 ms in leaf hashing) when shutdown checkpoints
// staged fresh session snapshots. Shutdown/quit flushes must perform zero entry-hash work.

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import { createRendererShutdownCheckpointService } from '../../../core-desktop/renderer-shutdown-checkpoint-service'
import { buildProfileStateCutoverFixture } from '../../profile-state-cutover-fixture'
import { ProfileStateSqliteAuthority } from '../../profile-state/profile-state-sqlite-authority'
import { Store } from '../store'
import { DelayedAuthority } from './profile-state-delayed-authority-fixture'
import type * as EntryHashModule from './workspace-session-save-baseline-entry-hash'
import {
  SlicedBaselineEntryHashSeeder,
  structuralEntryHash
} from './workspace-session-save-baseline-entry-hash'

vi.mock('./workspace-session-save-baseline-entry-hash', async (importOriginal) => {
  const actual = await importOriginal<typeof EntryHashModule>()
  return {
    ...actual,
    structuralEntryHash: vi.fn(actual.structuralEntryHash)
  }
})

const structuralEntryHashSpy = vi.mocked(structuralEntryHash)
const cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  structuralEntryHashSpy.mockClear()
  for (const cleanup of cleanups.splice(0)) {
    await cleanup()
  }
})

async function createQuitPerfFixture(entryCount: number) {
  const appDir = mkdtempSync(join(tmpdir(), 'orca-quit-hash-perf-app-'))
  const directory = mkdtempSync(join(tmpdir(), 'orca-quit-hash-perf-'))
  installFakeAppEnvironment({ getPath: () => appDir })
  const dbPath = join(directory, 'profile-state.db')
  const inner = new ProfileStateSqliteAuthority(dbPath, 'quit-hash-perf')
  const initial = buildProfileStateCutoverFixture(directory)
  const closeIntents: NonNullable<
    PersistedState['workspaceSession']['pairedTerminalTabCloseIntentsByEnvironment']
  > = {}
  const now = Date.now()
  for (let i = 0; i < entryCount; i += 1) {
    closeIntents[`env-${i}`] = [
      {
        hostTabIds: [`tab-quit-perf-${i}`],
        worktreeId: `repo-1::/tmp/quit-perf-wt-${i}`,
        closedAt: now - i
      }
    ]
  }
  initial.workspaceSession.pairedTerminalTabCloseIntentsByEnvironment = closeIntents
  inner.writeSerializedState(Buffer.from(JSON.stringify(initial)))
  const authority = new DelayedAuthority(inner)
  const store = new Store({
    dataFile: join(directory, 'orca-data.json'),
    profileStateAuthority: authority,
    saveBaselineOptions: {
      verifyMode: 'heal',
      auditEveryNSaves: 32,
      idleAuditMs: 60_000
    }
  })
  cleanups.push(async () => {
    await store.freezeWritesAsync()
    rmSync(directory, { recursive: true, force: true })
    rmSync(appDir, { recursive: true, force: true })
  })
  await store.flushPendingOrThrowAsync()
  expect(
    Object.keys(store.getWorkspaceSession().pairedTerminalTabCloseIntentsByEnvironment ?? {})
  ).toHaveLength(entryCount)
  const readDiskState = (): PersistedState => {
    const reader = new ProfileStateSqliteAuthority(dbPath, 'quit-hash-perf')
    try {
      const parsed: PersistedState = JSON.parse(reader.readSerializedState() ?? '{}')
      return parsed
    } finally {
      reader.close()
    }
  }
  return { store, authority, readDiskState }
}

describe('WorkspaceSessionSaveBaseline quit entry-hash performance contract', () => {
  it.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
    'performs zero structuralEntryHash calls across shutdown checkpoint and final quit flush',
    async () => {
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
      const { store, readDiskState } = await createQuitPerfFixture(60)
      await vi.advanceTimersByTimeAsync(1_000)

      // Prove the spy observes normal patch hashing before quit starts.
      store.setWorkspaceSession({
        ...store.getWorkspaceSession(),
        activeWorktreeIdsOnShutdown: ['wt-normal-save']
      })
      await store.flushPendingOrThrowAsync({ trackedOnly: true })
      expect(structuralEntryHashSpy).toHaveBeenCalledTimes(1)

      const seederSliceSpy = vi.spyOn(SlicedBaselineEntryHashSeeder.prototype, 'runSlice')
      structuralEntryHashSpy.mockClear()

      // Full quit flow: before-quit suspension -> renderer shutdown checkpoint (60 cloned leaves) -> will-quit whole checkpoint -> final flush.
      store.suspendSaveBaselineHashingForQuit()
      const clonedSession = structuredClone(store.getWorkspaceSession())
      clonedSession.activeWorktreeIdsOnShutdown = ['wt-quit-staged']
      const checkpoints = createRendererShutdownCheckpointService(store)
      const stage = checkpoints.stage({ sessions: [{ state: clonedSession }], ui: {} })
      expect(stage.staged).toEqual({ ok: true })
      expect(await stage.durable).toEqual({ ok: true })

      await store.flushPendingOrThrowAsync({
        drainToStableGeneration: false,
        fullCheckpoint: true
      })
      await store.flushFinalOrThrowAsync()
      await vi.advanceTimersByTimeAsync(60_000)

      expect(structuralEntryHashSpy).toHaveBeenCalledTimes(0)
      expect(seederSliceSpy).toHaveBeenCalledTimes(0)
      expect(readDiskState().workspaceSession.activeWorktreeIdsOnShutdown).toEqual([
        'wt-quit-staged'
      ])
    }
  )

  it.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
    'performs zero structuralEntryHash calls for a queued selective write drained after quitFlushStarted',
    async () => {
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
      const { store, authority, readDiskState } = await createQuitPerfFixture(60)
      await vi.advanceTimersByTimeAsync(1_000)
      const seederSliceSpy = vi.spyOn(SlicedBaselineEntryHashSeeder.prototype, 'runSlice')
      structuralEntryHashSpy.mockClear()

      // Hold a first write in flight so a second selective write is queued when flushFinalOrThrowAsync sets quitFlushStarted.
      const firstGate = authority.pause()
      store.updateSettings({ terminalFontSize: 15 })
      const firstFlush = store.flushPendingOrThrowAsync({
        drainToStableGeneration: false,
        trackedOnly: true
      })
      await firstGate.started.promise

      const clonedSession = structuredClone(store.getWorkspaceSession())
      clonedSession.activeWorktreeIdsOnShutdown = ['wt-drained-during-quit']
      store.setWorkspaceSession(clonedSession)
      const secondFlush = store.flushPendingOrThrowAsync({
        drainToStableGeneration: false,
        trackedOnly: true
      })

      // Start final quit flush while the second selective write is still waiting behind the first.
      const finalQuit = store.flushFinalOrThrowAsync()
      firstGate.finish.resolve()
      await Promise.all([firstFlush, secondFlush, finalQuit])

      expect(structuralEntryHashSpy).toHaveBeenCalledTimes(0)
      expect(seederSliceSpy).toHaveBeenCalledTimes(0)
      expect(readDiskState().workspaceSession.activeWorktreeIdsOnShutdown).toEqual([
        'wt-drained-during-quit'
      ])
    }
  )
})
