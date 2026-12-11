import { useMemo } from 'react'
import {
  taskFolderSourceControlTarget,
  type TaskFolderSourceControlRoute
} from '@/runtime/source-control/git/runtime-task-folder-client'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'

/**
 * Route a Task Folder's unified Source Control to the host that owns its checkouts; `null` is no
 * Task Folder, or a host with no route (SSH). No support check gates it: the panel's own read
 * reports an offline host, and an older Orca's method-not-found becomes the update message.
 */
export function useTaskFolderSourceControlRoute(
  taskFolder: { worktreeId: string; hostId: ExecutionHostId | null | undefined } | null
): TaskFolderSourceControlRoute | null {
  const worktreeId = taskFolder?.worktreeId ?? null
  const hostId = taskFolder?.hostId
  return useMemo(() => {
    const target = worktreeId === null ? null : taskFolderSourceControlTarget(hostId)
    return target && worktreeId !== null ? { target, worktreeId, hostId: hostId ?? null } : null
  }, [hostId, worktreeId])
}
