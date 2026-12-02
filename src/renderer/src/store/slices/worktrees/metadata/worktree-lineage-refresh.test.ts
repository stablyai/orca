import { afterEach, describe, expect, it } from 'vitest'
import type { WorktreeLineage } from '../../../../../../shared/worktree/lineage-types'
import type { AppState } from '../../../types'
import { runCoalescedLocalLineageRefresh } from './local-worktree-lineage-refresh'
import { refreshWorktreeLineageForTarget } from './worktree-lineage-refresh'

function createLineageStore() {
  let state = {
    worktreeLineageById: {},
    workspaceLineageByChildKey: {},
    crossStoreLineageByStoreKey: {},
    repos: [],
    worktreesByRepo: {},
    detectedWorktreesByRepo: {}
  } as unknown as AppState
  const set = (updater: unknown) => {
    const next = typeof updater === 'function' ? updater(state) : updater
    if (next && next !== state) {
      state = { ...state, ...next }
    }
  }
  const getState = () => state
  const replaceState = (patch: Partial<AppState>) => {
    state = { ...state, ...patch }
  }
  return { set: set as never, getState, replaceState }
}

describe('refreshWorktreeLineageForTarget local coalescing and revision gating', () => {
  const originalWindow = globalThis.window

  afterEach(() => {
    if (originalWindow === undefined) {
      delete (globalThis as Record<string, unknown>).window
    } else {
      globalThis.window = originalWindow
    }
  })

  it('keeps lineage identity stable on unchanged replies and fetches fresh after external store resets', async () => {
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    let serverRevision = 'epoch:1'
    let serverLineage: Record<string, { parentWorktreeId: string; createdAt: number }> = {
      'r1::/wt1': { parentWorktreeId: 'r1::/root', createdAt: 10 }
    }
    let firstStarted = false
    const seenSince: (string | undefined)[] = []
    const listLineage = async (args?: { sinceRevision?: string }) => {
      seenSince.push(args?.sinceRevision)
      if (!firstStarted) {
        firstStarted = true
        await firstGate
      }
      if (args?.sinceRevision === serverRevision) {
        return { unchanged: true, revision: serverRevision }
      }
      return {
        revision: serverRevision,
        lineage: serverLineage,
        workspaceLineage: {}
      }
    }
    ;(globalThis as unknown as { window: unknown }).window = {
      api: { worktrees: { listLineage } }
    }

    const { set, getState, replaceState } = createLineageStore()
    const burst = Array.from({ length: 6 }, () =>
      refreshWorktreeLineageForTarget({ kind: 'local' }, set, getState)
    )
    releaseFirst()
    await Promise.all(burst)

    const afterBurst = getState().worktreeLineageById
    expect(afterBurst).toEqual(serverLineage)

    // Subsequent unchanged refresh preserves exact object identity.
    await refreshWorktreeLineageForTarget({ kind: 'local' }, set, getState)
    expect(getState().worktreeLineageById).toBe(afterBurst)

    // External store reset clears the cached revision so the next refresh fetches full lineage.
    replaceState({ worktreeLineageById: {} })
    await refreshWorktreeLineageForTarget({ kind: 'local' }, set, getState)
    expect(getState().worktreeLineageById).toEqual(serverLineage)
    expect(seenSince.at(-1)).toBeUndefined()

    // Server revision bump delivers the updated lineage.
    serverRevision = 'epoch:2'
    serverLineage = {
      ...serverLineage,
      'r1::/wt2': { parentWorktreeId: 'r1::/root', createdAt: 20 }
    }
    await refreshWorktreeLineageForTarget({ kind: 'local' }, set, getState)
    expect(getState().worktreeLineageById).toEqual(serverLineage)
  })

  it('drops stale sinceRevision in runCoalescedLocalLineageRefresh when lineage map identity changes externally', async () => {
    const storeKey = {}
    let worktreeLineageById: Record<string, WorktreeLineage> = {}
    const workspaceLineageByChildKey = {}
    const seenSince: (string | undefined)[] = []

    await runCoalescedLocalLineageRefresh(
      storeKey,
      () => ({ worktreeLineageById, workspaceLineageByChildKey }),
      async (since) => {
        seenSince.push(since)
        return 'rev-1'
      }
    )
    await runCoalescedLocalLineageRefresh(
      storeKey,
      () => ({ worktreeLineageById, workspaceLineageByChildKey }),
      async (since) => {
        seenSince.push(since)
        return 'rev-1'
      }
    )
    worktreeLineageById = {}
    await runCoalescedLocalLineageRefresh(
      storeKey,
      () => ({ worktreeLineageById, workspaceLineageByChildKey }),
      async (since) => {
        seenSince.push(since)
        return 'rev-1'
      }
    )

    expect(seenSince).toEqual([undefined, 'rev-1', undefined])
  })
})
