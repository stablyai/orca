// @vitest-environment happy-dom

import { renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { getWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import type { Worktree } from '#shared/worktree/types'
import { cloneDefaultWorkspaceStatuses } from '#shared/workspace/status/workspace-statuses'
import { buildUnambiguousWorktreeIdIndex } from '../../worktree-list/navigation/worktree-unambiguous-id-index'
import { planWorkspaceStatusAssignment } from '../../workspace-actions/context-menu/worktree-context-menu-policy'
import { useWorkspaceKanbanWorktreeActions } from './use-workspace-kanban-worktree-actions'

const statuses = cloneDefaultWorkspaceStatuses()

const copy = (hostId: string): Worktree =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the status path reads only these fields.
  ({ id: 'app::/src/fix', repoId: 'app', hostId, path: '/src/fix' }) as Worktree

describe('card menu status for a workspace id on two hosts', () => {
  it('writes to the host of the card that was chosen', () => {
    const cards = [copy('local'), copy('runtime:box')]
    const updateWorktreesMeta = vi.fn()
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

  it('pins the host of the card that was dragged when two hosts share an id', () => {
    const cards = [copy('local'), copy('runtime:box')]
    const updateWorktreesMeta = vi.fn()
    const { result } = renderHook(() =>
      useWorkspaceKanbanWorktreeActions(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: pinWorktreesByKey reads only these.
        {
          workspaceStatuses: statuses,
          worktreeById: buildUnambiguousWorktreeIdIndex(cards),
          worktreeByKey: new Map(cards.map((card) => [getWorktreeHostIdentity(card), card])),
          updateWorktreesMeta,
          maybeSyncTaskStatuses: vi.fn()
        } as unknown as Parameters<typeof useWorkspaceKanbanWorktreeActions>[0]
      )
    )

    result.current.pinWorktreesByKey([getWorktreeHostIdentity(cards[1])])

    expect(updateWorktreesMeta).toHaveBeenCalledWith([
      {
        worktreeId: 'app::/src/fix',
        updates: { isPinned: true },
        executionHostId: 'runtime:box'
      }
    ])
  })

  it('ignores an ambiguous bare id on the native pin drop path', () => {
    const cards = [copy('local'), copy('runtime:box')]
    const updateWorktreesMeta = vi.fn()
    const { result } = renderHook(() =>
      useWorkspaceKanbanWorktreeActions(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: pinWorktrees reads only these.
        {
          workspaceStatuses: statuses,
          worktreeById: buildUnambiguousWorktreeIdIndex(cards),
          worktreeByKey: new Map(cards.map((card) => [getWorktreeHostIdentity(card), card])),
          updateWorktreesMeta,
          maybeSyncTaskStatuses: vi.fn()
        } as unknown as Parameters<typeof useWorkspaceKanbanWorktreeActions>[0]
      )
    )

    result.current.pinWorktrees([cards[1].id])

    expect(updateWorktreesMeta).not.toHaveBeenCalled()
  })
})
