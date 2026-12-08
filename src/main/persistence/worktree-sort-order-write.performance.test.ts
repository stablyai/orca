// Perf contract (scale-audit Flow 2 — idle-minute): writeWorktreeSortOrder previously called
// store.setWorktreeMeta() in a tight loop for up to ~2,800 worktrees, firing scheduleSave ->
// stateWriteListeners -> window-title-status invalidateBaseTitles() -> collectUnfilteredRows()
// (3,925 worktrees) O(N^2) times (~1,408 ms freeze on idle-minute).
// Batching sortOrder writes must emit <= 1 stateWrite notification with preservesWindowTitleFields,
// produce byte-identical WorktreeMeta state vs sequential writes, and window-title-status must skip
// sortOrder-only writes and coalesce burst title invalidations into 1 getAllBaseTitles() call.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { hostWorktreeTarget } from '../../shared/worktree/host-qualified-identity'
import { Store } from './loading-store/store'
import type { ProfileStateAuthority } from './loading-store/profile-writing/profile-state-authority'
import { writeWorktreeSortOrder } from './worktree-sort-order-write'
import {
  WindowTitleStatusCoordinator,
  shouldInvalidateWindowBaseTitles
} from '../window/window-title-status'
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

function makeStore(worktreeCount: number): { store: Store; orderedIds: string[] } {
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
    store.setWorktreeMeta(hostWorktreeTarget({ id, hostId: LOCAL_EXECUTION_HOST_ID }), {
      displayName: `wt-${i}`,
      sortOrder: worktreeCount - i
    })
  }
  return { store, orderedIds }
}

describe('worktree-sort-order-write scale contract (idle-minute)', () => {
  it('writes 2,800 sortOrder updates with 1 stateWrite event (not 2,800) and preserves window title fields', () => {
    const { store, orderedIds } = makeStore(2_800)
    // Reverse order so every row needs a new sortOrder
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

    // Differential oracle: batched write matches sequential per-row write byte-for-byte on sortOrder & meta
    const oracle = makeStore(100)
    const oracleReversed = oracle.orderedIds.toReversed()
    const batchStore = makeStore(100)
    const now = 1_700_000_000_123
    const oracleWritten = writeWorktreeSortOrder(
      {
        getWorktreeMeta: (id) => oracle.store.getWorktreeMeta(id),
        getWorktreeMetaForHost: (id, h) => oracle.store.getWorktreeMetaForHost(id, h),
        getRepos: () => oracle.store.getRepos(),
        setWorktreeMeta: (target, meta) => oracle.store.setWorktreeMeta(target, meta)
      },
      { orderedIds: oracleReversed },
      () => false,
      now
    )
    const batchWritten = writeWorktreeSortOrder(
      batchStore.store,
      { orderedIds: oracleReversed },
      () => false,
      now
    )
    expect(batchWritten).toEqual(oracleWritten)
    for (const id of oracleReversed) {
      const a = oracle.store.getWorktreeMetaForHost(id, LOCAL_EXECUTION_HOST_ID)
      const b = batchStore.store.getWorktreeMetaForHost(id, LOCAL_EXECUTION_HOST_ID)
      expect(b?.sortOrder).toBe(a?.sortOrder)
      expect(b?.displayName).toBe(a?.displayName)
      expect(b?.hostId).toBe(a?.hostId)
    }
  })

  it('skips window base-title invalidation for sortOrder-only writes and coalesces bursts into 1 scan', async () => {
    expect(
      shouldInvalidateWindowBaseTitles(
        ['worktreeMeta', 'worktreeMetaByIdentity', 'worktreeIdentityAliases'],
        { preservesWindowTitleFields: true },
        false
      )
    ).toBe(false)
    expect(
      shouldInvalidateWindowBaseTitles(
        ['worktreeMeta', 'worktreeMetaByIdentity', 'worktreeIdentityAliases'],
        undefined,
        false
      )
    ).toBe(true)

    let scans = 0
    const coordinator = new WindowTitleStatusCoordinator({
      ownerOf: () => MAIN_WINDOW_KEY,
      listFullWindowKeys: () => [MAIN_WINDOW_KEY, 'win-2'],
      getBaseTitle: (k) => (k === MAIN_WINDOW_KEY ? 'Orca' : 'repo — Orca'),
      getAllBaseTitles: () => {
        scans++
        return new Map([
          [MAIN_WINDOW_KEY, 'Orca'],
          ['win-2', 'repo — Orca']
        ])
      },
      setWindowTitle: () => {}
    })

    for (let i = 0; i < 500; i++) {
      coordinator.scheduleInvalidateBaseTitles()
    }
    await Promise.resolve()
    expect(scans).toBe(1)
  })
})
