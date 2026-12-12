import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../../../../shared/execution-host/execution-host'
import { readWorkerTerminalHostScope } from '../../../../../../../shared/orchestration/workers/worker-terminal-host-scope'
import { resolveTerminalWorkspacePath } from '../../../../../../../shared/shell/launch/terminal-startup-cwd'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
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
  workspaceId: string | null | undefined,
  hostId?: ExecutionHostId
): string | null {
  if (!workspaceId) {
    return null
  }
  return (
    runtime.getWorkspaceTaskFolderRoot(workspaceId, hostId) ??
    resolveTerminalWorkspacePath(workspaceId, (folderWorkspaceId) =>
      runtime.getFolderWorkspacePath(folderWorkspaceId)
    )
  )
}

/** The host whose metadata describes a worker's workspace: a paired server's worker reads that
 *  server's, never this machine's; otherwise the host its worktree or terminal scope names. */
function workerWorkspaceHostId(
  pairedServerEnvironmentId: string | null | undefined,
  hostScope: string | null | undefined
): ExecutionHostId | undefined {
  if (pairedServerEnvironmentId) {
    return toRuntimeExecutionHostId(pairedServerEnvironmentId)
  }
  const scope = readWorkerTerminalHostScope(hostScope)
  if (scope.kind === 'local') {
    return LOCAL_EXECUTION_HOST_ID
  }
  if (scope.kind !== 'remote') {
    return undefined
  }
  if (scope.scope?.kind === 'ssh') {
    return toSshExecutionHostId(scope.scope.targetId)
  }
  const runtimeHost = parseExecutionHostId(scope.id)
  return runtimeHost?.kind === 'runtime' ? runtimeHost.id : undefined
}

/** worker-list's page rows by Dispatch, each with its workspace's host; one read finds the page's
 *  paired-server workers. */
export function indexWorkerListRows<
  T extends { dispatchId: string; resource: { host_scope: string | null } | null }
>(
  db: OrchestrationDb,
  rows: readonly T[]
): Map<string, T & { workspaceHostId: ExecutionHostId | undefined }> {
  const pairedServers = new Map(
    db
      .listFederatedDispatchesByIds(rows.map((row) => row.dispatchId))
      .map((federated) => [federated.dispatch_id, federated.environment_id])
  )
  return new Map(
    rows.map((row) => [
      row.dispatchId,
      {
        ...row,
        workspaceHostId: workerWorkspaceHostId(
          pairedServers.get(row.dispatchId),
          row.resource?.host_scope
        )
      }
    ])
  )
}

function worktreeEffect(
  effects: unknown
): { id?: unknown; branch?: unknown; hostScope?: unknown } | undefined {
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
  worker: {
    dispatchId: string | undefined
    taskId: string
    workspaceId: string | null | undefined
    effects: unknown
  }
) {
  const db = runtime.getOrchestrationDb()
  const effect = worktreeEffect(worker.effects)
  const hostId =
    worker.workspaceId && worker.dispatchId
      ? workerWorkspaceHostId(
          db.getFederatedDispatch(worker.dispatchId)?.environment_id,
          typeof effect?.hostScope === 'string'
            ? effect.hostScope
            : db.getDispatchContextById(worker.dispatchId)?.host_scope
        )
      : undefined
  return {
    ...shown,
    taskTitle: db.getTask(worker.taskId)?.task_title ?? null,
    worktreePath: workerWorkspacePath(runtime, worker.workspaceId, hostId),
    branch: typeof effect?.branch === 'string' ? effect.branch : null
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
    dispatchId:
      'dispatchId' in receipt && typeof receipt.dispatchId === 'string'
        ? receipt.dispatchId
        : undefined,
    taskId: receipt.taskId,
    workspaceId: typeof workspaceId === 'string' ? workspaceId : undefined,
    effects
  })
}

type ShownWorker = {
  dispatch: { id: string; taskId: string }
  worker: { worktreeId: string | null; effects: unknown }
  projection: { workspace: { id: string } | null } | null
}

/** worker-show names the same workspace worker-list does: the projection's, else the worker row's. */
export function withWorkerShowTaskAndWorkspace<T extends ShownWorker>(
  runtime: TaskAndWorkspaceRuntime,
  shown: T
) {
  return withTaskAndWorkspace(runtime, shown, {
    dispatchId: shown.dispatch.id,
    taskId: shown.dispatch.taskId,
    workspaceId: shown.projection?.workspace?.id ?? shown.worker.worktreeId,
    effects: shown.worker.effects
  })
}
