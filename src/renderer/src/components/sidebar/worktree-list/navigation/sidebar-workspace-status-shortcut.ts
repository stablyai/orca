import type {
  WorkspaceStatus,
  WorkspaceStatusDefinition,
  Worktree
} from '../../../../../../shared/worktree/types'

export const DONE_WORKSPACE_STATUS_ID: WorkspaceStatus = 'completed'

export function resolveSidebarStatusShortcutTargets<T extends Pick<Worktree, 'id'>>(args: {
  selectedWorktrees: readonly T[]
  focusedWorktree: T | null | undefined
}): readonly T[] {
  if (args.selectedWorktrees.length > 0) {
    return args.selectedWorktrees
  }
  return args.focusedWorktree ? [args.focusedWorktree] : []
}

export function resolveDoneWorkspaceStatusId(
  statuses: readonly WorkspaceStatusDefinition[]
): WorkspaceStatus {
  const completed = statuses.find((status) => status.id === DONE_WORKSPACE_STATUS_ID)
  if (completed) {
    return completed.id
  }
  const doneByLabel = statuses.find((status) => status.label.trim().toLowerCase() === 'done')
  if (doneByLabel) {
    return doneByLabel.id
  }
  return DONE_WORKSPACE_STATUS_ID
}

export function applyWorkspaceStatusShortcut(args: {
  targets: readonly Pick<Worktree, 'id'>[]
  statusId: WorkspaceStatus
  onMoveWorktreeToStatus: (worktreeId: string, status: WorkspaceStatus) => void
  onMoveWorktreesToStatus: (worktreeIds: readonly string[], status: WorkspaceStatus) => void
}): boolean {
  const { targets, statusId, onMoveWorktreeToStatus, onMoveWorktreesToStatus } = args
  if (targets.length === 0) {
    return false
  }
  if (targets.length === 1) {
    onMoveWorktreeToStatus(targets[0].id, statusId)
    return true
  }
  onMoveWorktreesToStatus(
    targets.map((worktree) => worktree.id),
    statusId
  )
  return true
}
