// Perf contract (scale-audit Flow 2 — idle-minute): writeWorktreeSortOrder previously called
// store.setWorktreeMeta() in a tight loop for up to ~2,800 worktrees, firing scheduleSave ->
// stateWriteListeners -> window-title-status invalidateBaseTitles() -> collectUnfilteredRows()
// (3,925 worktrees) O(N^2) times (~1,408 ms freeze on idle-minute).
// Batching sortOrder writes must emit <= 1 stateWrite notification with preservesWindowTitleFields,
// produce whole-row identical WorktreeMeta state vs sequential writes, and window-title-status must
// skip sortOrder-only writes while still invalidating on real displayName writes.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { hostWorktreeTarget } from '../../shared/worktree/host-qualified-identity'
import type { WorktreeMeta } from '../../shared/worktree/meta-types'
import { Store } from './loading-store/store'
import type { ProfileStateAuthority } from './loading-store/profile-writing/profile-state-authority'
import { writeWorktreeSortOrder } from './worktree-sort-order-write'
import {
  WindowTitleStatusCoordinator,
  shouldInvalidateWindowBaseTitles
} from '../window/window-title-status-coordinator'
import type { StateWriteOptions } from './loading-store/profile-writing/write-scheduling'
import { MAIN_WINDOW_KEY } from '../../shared/window-ownership/window-claims'

const tempDirs: string[] = []
const openedStores: Store[] = []

afterEach(async () => {
  await Promise.all(openedStores.splice(0).map((s) => s.freezeWritesAsync()))
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function withoutInstanceId(
  meta: WorktreeMeta | undefined
): Omit<WorktreeMeta, 'instanceId'> | undefined {
  if (!meta) {
    return undefined
  }
  const { instanceId: _ignored, ...rest } = meta
  return rest
}

function makeStore(
  worktreeCount: number,
  seedMetaCount = worktreeCount
): { store: Store; orderedIds: string[] } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-sort-order-perf-'))
  tempDirs.push(dir)
  const authority: ProfileStateAuthority = {
    readSerializedState: () => undefined,
    writeSerializedState: () => {}
  }
  const store = new Store({
    dataFile: path.join(dir, 'orca-data.json'),
    profileStateAuthority: authority,
    skipLayoutOwnerLoadRepairs: true
  })
  openedStores.push(store)
  const repoId = 'repo-001'
  store.addRepo({
    id: repoId,
    path: '/tmp/repo-001',
    displayName: 'repo-001',
    badgeColor: '#000',
    addedAt: 1
  })
  const orderedIds: string[] = []
  for (let i = 0; i < worktreeCount; i++) {
    const id = `${repoId}::/tmp/repo-001/wt-${i}`
    orderedIds.push(id)
    if (i < seedMetaCount) {
      store.setWorktreeMeta(hostWorktreeTarget({ id, hostId: LOCAL_EXECUTION_HOST_ID }), {
        displayName: `wt-${i}`,
        sortOrder: worktreeCount - i,
        comment: `note-${i}`,
        isPinned: i % 5 === 0
      })
    }
  }
  return { store, orderedIds }
}

describe('worktree-sort-order-write scale contract (idle-minute)', () => {
  it('writes 2,800 sortOrder updates with 1 stateWrite event (not 2,800) and matches sequential whole-row oracle', () => {
    const { store, orderedIds } = makeStore(2_800)
    const reversed = orderedIds.toReversed()

    let stateWrites = 0
    let lastOptions: StateWriteOptions | undefined
    const unsubscribe = store.onStateWritten((_domains, options) => {
      stateWrites++
      lastOptions = options
    })

    const written = writeWorktreeSortOrder(
      store,
      { orderedIds: reversed },
      () => false,
      1_700_000_000_000
    )
    unsubscribe()

    expect(written.length).toBeGreaterThan(2_000)
    // Before fix: stateWrites === 2,799 (firing window-title-status O(N^2) = 1.4 s freeze).
    expect(stateWrites).toBe(1)
    expect(lastOptions?.preservesWindowTitleFields).toBe(true)
    expect(lastOptions?.preservesWorktreeMetaKeys).toBe(true)
    expect(lastOptions?.preservesUnreadState).toBe(true)
    expect(lastOptions?.preservesExternalConversationLinks).toBe(true)

    // Differential oracle: batched write matches sequential per-row setWorktreeMeta on whole rows and save options
    const oracle = makeStore(100)
    const batchStore = makeStore(100)
    const oracleReversed = oracle.orderedIds.toReversed()
    const now = 1_700_000_000_123

    let oracleOptions: StateWriteOptions | undefined
    const unsubOracle = oracle.store.onStateWritten((_domains, options) => {
      oracleOptions = options
    })
    let batchOptions: StateWriteOptions | undefined
    const unsubBatch = batchStore.store.onStateWritten((_domains, options) => {
      batchOptions = options
    })

    const batchWritten = writeWorktreeSortOrder(
      batchStore.store,
      { orderedIds: oracleReversed },
      () => false,
      now
    )
    for (const update of batchWritten) {
      oracle.store.setWorktreeMeta(
        hostWorktreeTarget({ id: update.worktreeId, hostId: LOCAL_EXECUTION_HOST_ID }),
        { sortOrder: update.sortOrder }
      )
    }
    unsubOracle()
    unsubBatch()

    expect(batchOptions).toEqual(oracleOptions)
    for (const id of oracleReversed) {
      expect(
        withoutInstanceId(batchStore.store.getWorktreeMetaForHost(id, LOCAL_EXECUTION_HOST_ID))
      ).toEqual(withoutInstanceId(oracle.store.getWorktreeMetaForHost(id, LOCAL_EXECUTION_HOST_ID)))
    }
  })

  it('clears preservesWorktreeMetaKeys on mixed batches with new rows and invalidates titles on real displayName writes', () => {
    // Mixed batch: 50 rows with prior meta + 50 brand-new rows with no prior meta.
    const mixedOracle = makeStore(100, 50)
    const mixedBatch = makeStore(100, 50)
    const mixedEntries = mixedBatch.orderedIds.map((id, index) => ({
      target: hostWorktreeTarget({ id, hostId: LOCAL_EXECUTION_HOST_ID }),
      meta: { sortOrder: 1_700_000_000_456 - index * 1_000 }
    }))
    let mixedOptions: StateWriteOptions | undefined
    let mixedWrites = 0
    const unsubMixed = mixedBatch.store.onStateWritten((_domains, options) => {
      mixedWrites++
      mixedOptions = options
    })
    mixedBatch.store.setWorktreeMetaBatch(mixedEntries)
    unsubMixed()

    expect(mixedWrites).toBe(1)
    expect(mixedOptions?.preservesWorktreeMetaKeys).not.toBe(true)
    expect(mixedOptions?.preservesWindowTitleFields).toBe(true)
    for (const entry of mixedEntries) {
      mixedOracle.store.setWorktreeMeta(entry.target, entry.meta)
    }
    for (const id of mixedBatch.orderedIds) {
      expect(
        withoutInstanceId(mixedBatch.store.getWorktreeMetaForHost(id, LOCAL_EXECUTION_HOST_ID))
      ).toEqual(
        withoutInstanceId(mixedOracle.store.getWorktreeMetaForHost(id, LOCAL_EXECUTION_HOST_ID))
      )
    }

    // Real store writes wired through shouldInvalidateWindowBaseTitles + WindowTitleStatusCoordinator:
    // sortOrder-only skips rescan, whereas a displayName write leaves preservesWindowTitleFields unset and rescans.
    const targetId = mixedBatch.orderedIds[0]!
    const target = hostWorktreeTarget({ id: targetId, hostId: LOCAL_EXECUTION_HOST_ID })
    let scans = 0
    const appliedTitles = new Map<string, string>()
    const coordinator = new WindowTitleStatusCoordinator({
      ownerOf: () => MAIN_WINDOW_KEY,
      listFullWindowKeys: () => [MAIN_WINDOW_KEY, 'win-2'],
      getBaseTitle: (k) =>
        k === MAIN_WINDOW_KEY
          ? 'Orca'
          : `${mixedBatch.store.getWorktreeMetaForHost(targetId, LOCAL_EXECUTION_HOST_ID)?.displayName ?? 'wt'} — Orca`,
      getAllBaseTitles: () => {
        scans++
        const label =
          mixedBatch.store.getWorktreeMetaForHost(targetId, LOCAL_EXECUTION_HOST_ID)?.displayName ??
          'wt'
        return new Map([
          [MAIN_WINDOW_KEY, 'Orca'],
          ['win-2', `${label} — Orca`]
        ])
      },
      setWindowTitle: (k, title) => {
        appliedTitles.set(k, title)
      }
    })
    coordinator.invalidateBaseTitles()
    expect(scans).toBe(1)

    let lastWriteOptions: StateWriteOptions | undefined
    const unsubTitle = mixedBatch.store.onStateWritten((domains, options) => {
      lastWriteOptions = options
      if (shouldInvalidateWindowBaseTitles(domains, options, false)) {
        coordinator.invalidateBaseTitles()
      }
    })

    // 1. sortOrder-only write preserves window title fields -> no rescan.
    mixedBatch.store.setWorktreeMeta(target, { sortOrder: 999 })
    expect(lastWriteOptions?.preservesWindowTitleFields).toBe(true)
    expect(scans).toBe(1)

    // 2. Real displayName write must NOT set preservesWindowTitleFields and MUST invalidate & update title.
    mixedBatch.store.setWorktreeMeta(target, { displayName: 'Renamed Task' })
    expect(lastWriteOptions?.preservesWindowTitleFields).not.toBe(true)
    expect(scans).toBe(2)
    expect(appliedTitles.get('win-2')).toBe('Renamed Task — Orca')

    unsubTitle()
  })
})
