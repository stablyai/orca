import type {
  WorkspaceStatus,
  WorkspaceStatusDefinition,
  Worktree
} from '#shared/worktree/types'
import type { DraggedWorktreeCopies } from '../drag/dragged-worktree-copies'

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
): WorkspaceStatus | null {
  const completed = statuses.find((status) => status.id === DONE_WORKSPACE_STATUS_ID)
  if (completed) {
    return completed.id
  }
  const doneByLabel = statuses.find((status) => status.label.trim().toLowerCase() === 'done')
  if (doneByLabel) {
    return doneByLabel.id
  }
  return null
}

export function applyWorkspaceStatusShortcut(args: {
  targets: readonly Pick<Worktree, 'id' | 'hostId'>[]
  statusId: WorkspaceStatus
  onMoveWorktreesToStatus: (
    worktreeIds: readonly string[],
    status: WorkspaceStatus,
    draggedCopies?: DraggedWorktreeCopies
  ) => void
}): boolean {
  const { targets, statusId, onMoveWorktreesToStatus } = args
  if (targets.length === 0) {
    return false
  }
  const draggedCopies: DraggedWorktreeCopies = targets.map(({ id, hostId }) => ({ id, hostId }))
  onMoveWorktreesToStatus(
    targets.map((worktree) => worktree.id),
    statusId,
    draggedCopies
  )
  return true
}
