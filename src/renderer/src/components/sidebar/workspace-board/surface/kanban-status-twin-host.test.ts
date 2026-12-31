// @vitest-environment happy-dom

import { renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { getWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import type { Worktree } from '#shared/worktree/types'
import { cloneDefaultWorkspaceStatuses } from '#shared/workspace/status/workspace-statuses'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { buildUnambiguousWorktreeIdIndex } from '../../worktree-list/navigation/worktree-unambiguous-id-index'
import { planWorkspaceStatusAssignment } from '../../workspace-actions/context-menu/worktree-context-menu-policy'
import { useWorkspaceKanbanWorktreeActions } from './use-workspace-kanban-worktree-actions'

const persistWorktreeMeta = vi.fn<(target: unknown, worktreeId: string) => Promise<void>>(
  async () => {}
)
vi.mock('@/store/slices/worktrees/metadata/worktree-meta-persist', () => ({
  persistWorktreeMeta: (target: unknown, worktreeId: string) =>
    persistWorktreeMeta(target, worktreeId)
}))

const statuses = cloneDefaultWorkspaceStatuses()

const copy = (hostId: string): Worktree =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the status path reads only these fields.
  ({ id: 'app::/src/fix', repoId: 'app', hostId, path: '/src/fix' }) as Worktree

describe('card menu status for a workspace id on two hosts', () => {
  it('writes to the host of the card that was chosen', () => {
    const cards = [copy('local'), copy('runtime:box')]
    const updateWorktreesMeta = vi.fn(async (updates) => ({ succeeded: updates }))
    const { result } = renderHook(() =>
      useWorkspaceKanbanWorktreeActions(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: moveWorktreesToStatus reads only these.
        {
          workspaceStatuses: statuses,
          worktreeById: buildUnambiguousWorktreeIdIndex(cards),
          worktreeByKey: new Map(cards.map((card) => [getWorktreeHostIdentity(card), card])),
          updateWorktreesMeta,
          maybeSyncTaskStatuses: vi.fn()
        } as unknown as Parameters<typeof useWorkspaceKanbanWorktreeActions>[0]
      )
    )
    const plan = planWorkspaceStatusAssignment([cards[1]], 'in-review', () => statuses, true)
    if (plan.kind !== 'board-sync') {
      throw new Error('expected the board path')
    }

    // What the card menu hands the board.
    result.current.moveWorktreesToStatus(plan.worktreeKeys, 'in-review')

    expect(updateWorktreesMeta).toHaveBeenCalledWith([
      {
        worktreeId: 'app::/src/fix',
        updates: { workspaceStatus: 'in-review' },
        executionHostId: 'runtime:box'
      }
    ])
  })
})

describe('workspace board task status sync after metadata save', () => {
  const flushAsync = async (): Promise<void> => {
    for (let i = 0; i < 6; i++) {
      await Promise.resolve()
    }
  }

  const setupStoreWithCards = (cards: Worktree[]) => {
    const store = createTestStore()
    store.setState({
      workspaceStatuses: statuses,
      worktreesByRepo: {
        app: cards
      },
      fetchWorktrees: vi.fn().mockResolvedValue(true)
    })
    return store
  }

  it('does not sync task status when a single card move fails to persist', async () => {
    persistWorktreeMeta.mockReset()
    persistWorktreeMeta.mockRejectedValueOnce(new Error('save rejected'))
    const card = makeWorktree({
      id: 'app::/src/fail-single',
      repoId: 'app',
      hostId: 'local',
      workspaceStatus: 'todo',
      linkedLinearIssue: 'ENG-1'
    })
    const store = setupStoreWithCards([card])
    const maybeSyncTaskStatuses = vi.fn()
    const { result } = renderHook(() =>
      useWorkspaceKanbanWorktreeActions(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: moveWorktreeToStatus reads only these.
        {
          workspaceStatuses: statuses,
          worktreeById: buildUnambiguousWorktreeIdIndex([card]),
          worktreeByKey: new Map([[getWorktreeHostIdentity(card), card]]),
          updateWorktreeMeta: store.getState().updateWorktreeMeta,
          updateWorktreesMeta: store.getState().updateWorktreesMeta,
          maybeSyncTaskStatuses
        } as unknown as Parameters<typeof useWorkspaceKanbanWorktreeActions>[0]
      )
    )

    result.current.moveWorktreeToStatus(card.id, 'done')
    await flushAsync()

    expect(persistWorktreeMeta).toHaveBeenCalledTimes(1)
    expect(maybeSyncTaskStatuses).not.toHaveBeenCalled()
  })

  it('syncs only cards whose batch status save succeeded', async () => {
    persistWorktreeMeta.mockReset()
    persistWorktreeMeta.mockImplementation(async (_target, worktreeId) => {
      if (worktreeId === 'app::/src/batch-fail') {
        throw new Error('save rejected')
      }
    })
    const saved = makeWorktree({
      id: 'app::/src/batch-ok',
      repoId: 'app',
      hostId: 'local',
      workspaceStatus: 'todo',
      linkedLinearIssue: 'ENG-2'
    })
    const failed = makeWorktree({
      id: 'app::/src/batch-fail',
      repoId: 'app',
      hostId: 'local',
      workspaceStatus: 'todo',
      linkedLinearIssue: 'ENG-3'
    })
    const cards = [saved, failed]
    const store = setupStoreWithCards(cards)
    const maybeSyncTaskStatuses = vi.fn()
    const { result } = renderHook(() =>
      useWorkspaceKanbanWorktreeActions(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: moveWorktreesToStatus reads only these.
        {
          workspaceStatuses: statuses,
          worktreeById: buildUnambiguousWorktreeIdIndex(cards),
          worktreeByKey: new Map(cards.map((card) => [getWorktreeHostIdentity(card), card])),
          updateWorktreeMeta: store.getState().updateWorktreeMeta,
          updateWorktreesMeta: store.getState().updateWorktreesMeta,
          maybeSyncTaskStatuses
        } as unknown as Parameters<typeof useWorkspaceKanbanWorktreeActions>[0]
      )
    )

    result.current.moveWorktreesToStatus(cards.map(getWorktreeHostIdentity), 'done')
    await flushAsync()

    expect(persistWorktreeMeta).toHaveBeenCalledTimes(2)
    expect(maybeSyncTaskStatuses).toHaveBeenCalledTimes(1)
    expect(maybeSyncTaskStatuses).toHaveBeenCalledWith([getWorktreeHostIdentity(saved)], 'done')
  })

  it('does not sync task status when a dropped card fails to persist', async () => {
    persistWorktreeMeta.mockReset()
    persistWorktreeMeta.mockRejectedValueOnce(new Error('save rejected'))
    const card = makeWorktree({
      id: 'app::/src/drop-fail',
      repoId: 'app',
      hostId: 'local',
      workspaceStatus: 'todo',
      linkedLinearIssue: 'ENG-4'
    })
    const store = setupStoreWithCards([card])
    const maybeSyncTaskStatuses = vi.fn()
    const { result } = renderHook(() =>
      useWorkspaceKanbanWorktreeActions(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dropWorktreesAtEndOfStatus reads only these.
        {
          boardDragGroups: [],
          laneFullWorktreeIds: new Map(),
          laneViews: new Map(),
          sortBy: 'name',
          workspaceStatuses: statuses,
          worktreeById: buildUnambiguousWorktreeIdIndex([card]),
          worktreeByKey: new Map([[getWorktreeHostIdentity(card), card]]),
          manualOrderCatalog: { rankByKey: new Map(), orderedKeys: [] },
          worktreesByStatus: new Map(),
          updateWorktreeMeta: store.getState().updateWorktreeMeta,
          updateWorktreesMeta: store.getState().updateWorktreesMeta,
          maybeSyncTaskStatuses
        } as unknown as Parameters<typeof useWorkspaceKanbanWorktreeActions>[0]
      )
    )

    result.current.dropWorktreesAtEndOfStatus([card.id], 'done')
    await flushAsync()

    expect(persistWorktreeMeta).toHaveBeenCalledTimes(1)
    expect(maybeSyncTaskStatuses).not.toHaveBeenCalled()
  })
})
