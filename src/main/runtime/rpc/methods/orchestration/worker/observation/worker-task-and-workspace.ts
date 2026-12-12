import { resolveTerminalWorkspacePath } from '../../../../../../../shared/shell/launch/terminal-startup-cwd'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'

type WorkspacePathRuntime = Pick<
  OrcaRuntimeService,
  'getFolderWorkspacePath' | 'getWorkspaceTaskFolderRoot'
>
type TaskAndWorkspaceRuntime = WorkspacePathRuntime & Pick<OrcaRuntimeService, 'getOrchestrationDb'>

/** A TaskFolder runs in its own directory; a worktree id otherwise carries its path, and a folder
 *  workspace's path is in its record on this Orca. */
export function workerWorkspacePath(
  runtime: WorkspacePathRuntime,
  workspaceId: string | null | undefined
): string | null {
  if (!workspaceId) {
    return null
  }
  return (
    runtime.getWorkspaceTaskFolderRoot(workspaceId) ??
    resolveTerminalWorkspacePath(workspaceId, (folderWorkspaceId) =>
      runtime.getFolderWorkspacePath(folderWorkspaceId)
    )
  )
}

function worktreeEffect(effects: unknown): { id?: unknown; branch?: unknown } | undefined {
  for (const effect of Array.isArray(effects) ? effects : []) {
    if (typeof effect === 'object' && effect !== null && effect.kind === 'worktree') {
      return effect
    }
  }
  return undefined
}

function withTaskAndWorkspace<T extends object>(
  runtime: TaskAndWorkspaceRuntime,
  shown: T,
  worker: { taskId: string; workspaceId: string | null | undefined; effects: unknown }
) {
  const branch = worktreeEffect(worker.effects)?.branch
  return {
    ...shown,
    taskTitle: runtime.getOrchestrationDb().getTask(worker.taskId)?.task_title ?? null,
    worktreePath: workerWorkspacePath(runtime, worker.workspaceId),
    branch: typeof branch === 'string' ? branch : null
  }
}

export function withWorkerStartTaskAndWorkspace(
  runtime: TaskAndWorkspaceRuntime,
  receipt: unknown
): unknown {
  if (
    !receipt ||
    typeof receipt !== 'object' ||
    !('taskId' in receipt) ||
    typeof receipt.taskId !== 'string'
  ) {
    return receipt
  }
  const effects = 'effects' in receipt ? receipt.effects : undefined
  const workspaceId = worktreeEffect(effects)?.id
  return withTaskAndWorkspace(runtime, receipt, {
    taskId: receipt.taskId,
    workspaceId: typeof workspaceId === 'string' ? workspaceId : undefined,
    effects
  })
}

type ShownWorker = {
  dispatch: { taskId: string }
  worker: { worktreeId: string | null; effects: unknown }
  projection: { workspace: { id: string } | null } | null
}

/** worker-show names the same workspace worker-list does: the projection's, else the worker row's. */
export function withWorkerShowTaskAndWorkspace<T extends ShownWorker>(
  runtime: TaskAndWorkspaceRuntime,
  shown: T
) {
  return withTaskAndWorkspace(runtime, shown, {
    taskId: shown.dispatch.taskId,
    workspaceId: shown.projection?.workspace?.id ?? shown.worker.worktreeId,
    effects: shown.worker.effects
  })
}
