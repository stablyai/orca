import type { AppState } from '@/store/types'
import { splitWorktreeId, composeWorktreeId, worktreeIdentityKey } from '#shared/worktree/id'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import {
  resolveEditorExternalWatchTargetRows,
  type EditorExternalWatchTargetRows
} from './editor-external-watch-target-rows'

type WorktreesByRepo = AppState['worktreesByRepo']
const taskIdsByListing = new WeakMap<WorktreesByRepo, ReadonlyMap<string, string>>()

/** The multi-repo workspace whose panel opens this checkout's files; its own row is hidden there. */
export function taskWorkspaceIdOfMember(
  worktreesByRepo: WorktreesByRepo,
  memberWorktreeId: string
): string | undefined {
  let taskIds = taskIdsByListing.get(worktreesByRepo)
  if (!taskIds) {
    const next = new Map<string, string>()
    for (const row of Object.values(worktreesByRepo).flat()) {
      for (const { kind, repoId, checkoutPath } of row.taskFolderMembers ?? []) {
        if (kind === 'git' && repoId) {
          next.set(worktreeIdentityKey(composeWorktreeId(repoId, checkoutPath)), row.id)
        }
      }
    }
    taskIds = next
    taskIdsByListing.set(worktreesByRepo, taskIds)
  }
  return taskIds.get(worktreeIdentityKey(memberWorktreeId))
}

/** A hidden member shares its workspace's host, so that row says where to watch the member's path. */
export function resolveTaskMemberWatchRows(
  state: Parameters<typeof resolveEditorExternalWatchTargetRows>[0],
  memberWorktreeId: string,
  hostId: ExecutionHostId | null
): EditorExternalWatchTargetRows | null {
  const taskId = taskWorkspaceIdOfMember(selectWorktreesByRepo(state), memberWorktreeId)
  const path = splitWorktreeId(memberWorktreeId)?.worktreePath
  const task = taskId ? resolveEditorExternalWatchTargetRows(state, taskId, hostId) : null
  return task?.worktree && path ? { ...task, worktree: { ...task.worktree, path } } : null
}
