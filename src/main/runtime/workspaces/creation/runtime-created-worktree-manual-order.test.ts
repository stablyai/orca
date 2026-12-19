import { describe, expect, it } from 'vitest'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { HostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import { WORKTREE_META_PERSISTED_DEFAULTS } from '../../../../shared/worktree/metadata/meta-persisted-defaults'
import {
  persistRuntimeCreatedWorktreeMeta,
  resolveRuntimeCreatedWorktreeManualOrder
} from './runtime-created-worktree-manual-order'

function makeMeta(overrides: Partial<WorktreeMeta> = {}): WorktreeMeta {
  return {
    ...WORKTREE_META_PERSISTED_DEFAULTS,
    instanceId: 'inst',
    displayName: '',
    comment: '',
    isUnread: false,
    sortOrder: 0,
    lastActivityAt: 0,
    workspaceStatus: 'in-progress',
    ...overrides
  }
}

const gitRepo: Repo = {
  id: 'repo-1',
  path: '/workspaces/research',
  displayName: 'research',
  badgeColor: '#000',
  addedAt: 0
}

const folderRepo: Repo = {
  id: 'folder-1',
  kind: 'folder',
  path: '/workspaces/notes',
  displayName: 'notes',
  badgeColor: '#000',
  addedAt: 0
}

describe('resolveRuntimeCreatedWorktreeManualOrder', () => {
  it('places unnested runtime creates below main in Manual sort and skips non-manual or nested creates', () => {
    const metaById: Record<string, WorktreeMeta> = {
      'repo-1::/workspaces/research': makeMeta({ manualOrder: 3000 }),
      'repo-1::/workspaces/research/wt-a': makeMeta({ manualOrder: 2000 }),
      'repo-2::/workspaces/other': makeMeta({ manualOrder: 9000 })
    }
    const store = {
      getUI: () => ({ sortBy: 'manual' as const }),
      getAllWorktreeMeta: () => metaById,
      getAllWorktreeLineage: () => ({}),
      setWorktreeMeta: () => makeMeta()
    }

    expect(
      resolveRuntimeCreatedWorktreeManualOrder({
        store,
        repo: gitRepo,
        excludeWorktreeId: 'repo-1::/workspaces/research/wt-new',
        isNested: false,
        now: 10_000
      })
    ).toEqual({ manualOrder: 2500, companionUpdates: [] })

    expect(
      resolveRuntimeCreatedWorktreeManualOrder({
        store,
        repo: gitRepo,
        excludeWorktreeId: 'repo-1::/workspaces/research/wt-new',
        isNested: true,
        now: 10_000
      })
    ).toBeUndefined()

    expect(
      resolveRuntimeCreatedWorktreeManualOrder({
        store: { ...store, getUI: () => ({ sortBy: 'recent' as const }) },
        repo: gitRepo,
        excludeWorktreeId: 'repo-1::/workspaces/research/wt-new',
        isNested: false,
        now: 10_000
      })
    ).toBeUndefined()
  })

  it('places folder-project runtime creates below the primary folder workspace and persists companion anchor bumps', () => {
    const metaById: Record<string, WorktreeMeta> = {
      'folder-1::/workspaces/notes': makeMeta({ manualOrder: 3000 }),
      'folder-1::/workspaces/notes::workspace:11111111-1111-4111-8111-111111111111': makeMeta({
        manualOrder: 2999.5
      })
    }
    const writes: { id: string; manualOrder?: number }[] = []
    const store = {
      getUI: () => ({ sortBy: 'manual' as const }),
      getAllWorktreeMeta: () => metaById,
      getAllWorktreeLineage: () => ({}),
      setWorktreeMeta: (target: string | HostWorktreeTarget, updates: Partial<WorktreeMeta>) => {
        const id = typeof target === 'string' ? target : target.id
        writes.push({ id, manualOrder: updates.manualOrder })
        metaById[id] = { ...(metaById[id] ?? makeMeta()), ...updates }
        return metaById[id]!
      }
    }

    const newId = 'folder-1::/workspaces/notes::workspace:22222222-2222-4222-8222-222222222222'
    const { meta: persisted, companionManualOrderUpdates } = persistRuntimeCreatedWorktreeMeta(
      store,
      folderRepo,
      newId,
      {},
      10_000,
      { displayName: 'New note' },
      false
    )

    expect(persisted.manualOrder).toBe(9000)
    expect(companionManualOrderUpdates).toEqual([
      { worktreeId: 'folder-1::/workspaces/notes', manualOrder: 10_000 }
    ])
    expect(writes).toEqual([
      { id: newId, manualOrder: 9000 },
      { id: 'folder-1::/workspaces/notes', manualOrder: 10_000 }
    ])
  })

  it('commits manualOrderPlacement atomically on the host against live store order even when host sortBy differs', () => {
    const metaById: Record<string, WorktreeMeta> = {
      'repo-1::/workspaces/research': makeMeta({ manualOrder: 3000, displayName: 'main' }),
      'repo-1::/workspaces/research/wt-a': makeMeta({ manualOrder: 2000, displayName: 'Z' }),
      'repo-1::/workspaces/research/wt-b': makeMeta({ manualOrder: 2000, displayName: 'A' })
    }
    const batchWrites: { id: string; manualOrder?: number }[] = []
    const store = {
      // Paired remote host may not be in Manual sort locally while the requesting desktop is.
      getUI: () => ({ sortBy: 'smart' as const }),
      getAllWorktreeMeta: () => metaById,
      getAllWorktreeLineage: () => ({}),
      setWorktreeMeta: (target: HostWorktreeTarget, updates: Partial<WorktreeMeta>) => {
        metaById[target.id] = { ...(metaById[target.id] ?? makeMeta()), ...updates }
        return metaById[target.id]!
      },
      setWorktreeMetaBatch: (
        entries: readonly { target: HostWorktreeTarget; meta: Partial<WorktreeMeta> }[]
      ) =>
        entries.map((entry) => {
          batchWrites.push({ id: entry.target.id, manualOrder: entry.meta.manualOrder })
          metaById[entry.target.id] = {
            ...(metaById[entry.target.id] ?? makeMeta()),
            ...entry.meta
          }
          return metaById[entry.target.id]!
        })
    }

    const newId = 'repo-1::/workspaces/research/wt-new'
    const { meta, companionManualOrderUpdates } = persistRuntimeCreatedWorktreeMeta(
      store,
      gitRepo,
      newId,
      { manualOrderPlacement: { anchorWorktreeId: 'repo-1::/workspaces/research/wt-b' } },
      10_000,
      { displayName: 'wt-new' },
      false
    )

    // Sidebar order was main (3000), wt-b ("A", 2000), wt-a ("Z", 2000).
    expect(meta.manualOrder).toBe(8000)
    expect(companionManualOrderUpdates).toEqual([
      { worktreeId: 'repo-1::/workspaces/research', manualOrder: 10_000 },
      { worktreeId: 'repo-1::/workspaces/research/wt-b', manualOrder: 9000 },
      { worktreeId: 'repo-1::/workspaces/research/wt-a', manualOrder: 7000 }
    ])
    expect(batchWrites).toEqual([
      { id: 'repo-1::/workspaces/research', manualOrder: 10_000 },
      { id: 'repo-1::/workspaces/research/wt-b', manualOrder: 9000 },
      { id: 'repo-1::/workspaces/research/wt-a', manualOrder: 7000 }
    ])
  })

  it('preserves intervening user reorders that occurred before host metadata persistence', () => {
    // Before create started, main=3000 and wt-a=2999.5 (collapsed gap).
    // While create was in flight, the user dragged main below wt-a: wt-a=4000, main=1000.
    const metaById: Record<string, WorktreeMeta> = {
      'repo-1::/workspaces/research/wt-a': makeMeta({ manualOrder: 4000 }),
      'repo-1::/workspaces/research': makeMeta({ manualOrder: 1000 })
    }
    const store = {
      getUI: () => ({ sortBy: 'manual' as const }),
      getAllWorktreeMeta: () => metaById,
      getAllWorktreeLineage: () => ({}),
      setWorktreeMeta: (target: HostWorktreeTarget, updates: Partial<WorktreeMeta>) => {
        metaById[target.id] = { ...(metaById[target.id] ?? makeMeta()), ...updates }
        return metaById[target.id]!
      }
    }

    const newId = 'repo-1::/workspaces/research/wt-new'
    const { meta, companionManualOrderUpdates } = persistRuntimeCreatedWorktreeMeta(
      store,
      gitRepo,
      newId,
      { manualOrderPlacement: {} },
      10_000,
      { displayName: 'wt-new' },
      false
    )

    // Host observes wt-a is now above main, so it keeps main at 1000 and places wt-new on top.
    expect(meta.manualOrder).toBe(10_000)
    expect(companionManualOrderUpdates).toEqual([])
    expect(metaById['repo-1::/workspaces/research']!.manualOrder).toBe(1000)
    expect(metaById['repo-1::/workspaces/research/wt-a']!.manualOrder).toBe(4000)
  })

  it('places the first workspace below main even when main has no persisted WorktreeMeta row yet', () => {
    const store = {
      getUI: () => ({ sortBy: 'manual' as const }),
      getAllWorktreeMeta: () => ({}),
      getAllWorktreeLineage: () => ({}),
      setWorktreeMeta: () => makeMeta()
    }

    expect(
      resolveRuntimeCreatedWorktreeManualOrder({
        store,
        repo: gitRepo,
        excludeWorktreeId: 'repo-1::/workspaces/research/wt-1',
        manualOrderPlacement: {},
        isNested: false,
        now: 10_000
      })
    ).toEqual({ manualOrder: -1000, companionUpdates: [] })
  })

  it('stamps nested creates with now when client explicitly requested manualOrderPlacement', () => {
    const store = {
      getUI: () => ({ sortBy: 'smart' as const }),
      getAllWorktreeMeta: () => ({}),
      getAllWorktreeLineage: () => ({}),
      setWorktreeMeta: () => makeMeta()
    }

    expect(
      resolveRuntimeCreatedWorktreeManualOrder({
        store,
        repo: gitRepo,
        excludeWorktreeId: 'repo-1::/workspaces/research/wt-child',
        manualOrderPlacement: { anchorWorktreeId: 'repo-1::/workspaces/research' },
        isNested: true,
        now: 10_000
      })
    ).toEqual({ manualOrder: 10_000, companionUpdates: [] })
  })
})
