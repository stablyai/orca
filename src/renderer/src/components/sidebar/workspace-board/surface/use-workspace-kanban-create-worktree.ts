import { useCallback } from 'react'
import type { WorkspaceStatus } from '../../../../../../shared/worktree/types'
import { appStoreActions } from '@/store/actions'

export function useWorkspaceKanbanCreateWorktree(): {
  createWorktreeForStatus: (workspaceStatus: WorkspaceStatus) => void
} {
  const openModal = appStoreActions.openModal

  const createWorktreeForStatus = useCallback(
    (workspaceStatus: WorkspaceStatus) => {
      openModal('new-workspace-composer', {
        telemetrySource: 'sidebar',
        initialWorkspaceStatus: workspaceStatus
      })
    },
    [openModal]
  )

  return { createWorktreeForStatus }
}
