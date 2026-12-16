import { useCallback } from 'react'
import { useAppStore } from '@/store'
import '../../workspace-status/presentation/workspace-status'
import {
  getWorkspaceStatus,
  makeWorkspaceStatusId
} from '../../../../../../shared/workspace/status/workspace-statuses'

import {
  ownerHostDefinesStatus,
  selectAllKnownWorkspaceStatuses
} from '@/store/workspaces/status/host-workspace-status-columns'
import type { WorkspaceStatusDefinition, Worktree } from '../../../../../../shared/worktree/types'
import { translate } from '@/i18n/i18n'

type WorkspaceStatuses = ReturnType<typeof useAppStore.getState>['workspaceStatuses']

export function useWorkspaceKanbanStatusActions(args: {
  allWorktrees: readonly Worktree[]
  workspaceStatuses: WorkspaceStatuses
  /** Local plus paired hosts' columns: cards resolve and new ids stay unique against these. */
  boardStatuses: readonly WorkspaceStatusDefinition[]
  setWorkspaceStatuses: (statuses: WorkspaceStatuses) => void
  updateWorktreeMeta: ReturnType<typeof useAppStore.getState>['updateWorktreeMeta']
}) {
  const recordInteraction = (): void => {
    useAppStore.getState().recordFeatureInteraction('workspace-board-actions')
  }
  const handleRenameStatus = useCallback(
    (statusId: string, label: string) => {
      const trimmed = label.trim()
      if (!trimmed) {
        return
      }
      args.setWorkspaceStatuses(
        args.workspaceStatuses.map((status) =>
          status.id === statusId ? { ...status, label: trimmed } : status
        )
      )
      recordInteraction()
    },
    [args]
  )
  const handleChangeStatusColor = useCallback(
    (statusId: string, color: string) => {
      args.setWorkspaceStatuses(
        args.workspaceStatuses.map((status) =>
          status.id === statusId ? { ...status, color } : status
        )
      )
      recordInteraction()
    },
    [args]
  )
  const handleChangeStatusIcon = useCallback(
    (statusId: string, icon: string) => {
      args.setWorkspaceStatuses(
        args.workspaceStatuses.map((status) =>
          status.id === statusId ? { ...status, icon } : status
        )
      )
      recordInteraction()
    },
    [args]
  )
  const handleMoveStatus = useCallback(
    (statusId: string, direction: -1 | 1) => {
      const index = args.workspaceStatuses.findIndex((status) => status.id === statusId)
      const nextIndex = index + direction
      if (index === -1 || nextIndex < 0 || nextIndex >= args.workspaceStatuses.length) {
        return
      }
      const next = [...args.workspaceStatuses]
      const [moved] = next.splice(index, 1)
      next.splice(nextIndex, 0, moved)
      args.setWorkspaceStatuses(next)
      recordInteraction()
    },
    [args]
  )
  const handleAddStatus = useCallback(() => {
    const number = args.workspaceStatuses.length + 1
    // Ids stay ASCII slugs; only the visible default label follows the UI language.
    const idSeed = `Status ${number}`
    args.setWorkspaceStatuses([
      ...args.workspaceStatuses,
      {
        id: makeWorkspaceStatusId(idSeed, selectAllKnownWorkspaceStatuses(useAppStore.getState())),
        label: translate(
          'auto.components.sidebar.workspaceKanbanStatus.defaultLabel',
          'Status {{number}}',
          { number }
        )
      }
    ])
    recordInteraction()
  }, [args])
  const handleRemoveStatus = useCallback(
    (statusId: string) => {
      if (args.workspaceStatuses.length <= 1) {
        return
      }
      const index = args.workspaceStatuses.findIndex((status) => status.id === statusId)
      if (index === -1) {
        return
      }
      const next = args.workspaceStatuses.filter((status) => status.id !== statusId)
      const fallbackStatus = next[Math.min(index, next.length - 1)]?.id ?? next[0]!.id
      args.setWorkspaceStatuses(next)
      recordInteraction()
      const state = useAppStore.getState()
      // A later column can reuse this id; it must not inherit this one's hide choice.
      if (
        state.hiddenWorkspaceStatusIds.includes(statusId) &&
        !selectAllKnownWorkspaceStatuses(state).some((status) => status.id === statusId)
      ) {
        state.setHiddenWorkspaceStatusIds(
          state.hiddenWorkspaceStatusIds.filter((id) => id !== statusId)
        )
      }
      for (const worktree of args.allWorktrees) {
        // A host that still defines this id owns the card's column; rewriting it would change host data.
        if (ownerHostDefinesStatus(state, worktree, statusId)) {
          continue
        }
        if (getWorkspaceStatus(worktree, args.boardStatuses) === statusId) {
          void args.updateWorktreeMeta(
            worktree.id,
            { workspaceStatus: fallbackStatus },
            { executionHostId: worktree.hostId ?? 'local' }
          )
        }
      }
    },
    [args]
  )
  return {
    handleRenameStatus,
    handleChangeStatusColor,
    handleChangeStatusIcon,
    handleMoveStatus,
    handleAddStatus,
    handleRemoveStatus
  }
}
