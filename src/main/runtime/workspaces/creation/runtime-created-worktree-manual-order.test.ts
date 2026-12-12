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
    const persisted = persistRuntimeCreatedWorktreeMeta(
      store,
      folderRepo,
      newId,
      {},
      10_000,
      { displayName: 'New note' },
      false
    )

    expect(persisted.manualOrder).toBe(9000)
    expect(writes).toEqual([
      { id: newId, manualOrder: 9000 },
      { id: 'folder-1::/workspaces/notes', manualOrder: 10_000 }
    ])
  })
})
