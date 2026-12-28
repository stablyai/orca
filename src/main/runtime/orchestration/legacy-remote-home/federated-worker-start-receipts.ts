import { OrchestrationError } from '../orchestration-error'
import { errorData } from '../federation/remote-owned/remote-owned-answers'
import type { WorkerStartReceipt } from '#shared/orchestration/workers/orchestration-worker-start-result'
import type { OrchestrationWorkerLaunchReceipt } from '../../rpc/methods/orchestration/worker/start/launch/worker-launch-preferences'
import { retryWorkspaceGoneError } from '../../rpc/methods/orchestration/worker/start/worker-start-selector-refusal'

export function federatedFailedStartReason(
  params: { inheritedWorktree?: boolean; retryOf?: string; worktree?: string },
  remote: { failedStage?: string; lastError?: string; state: string }
): string {
  if (params.inheritedWorktree && params.retryOf && remote.failedStage === 'worktree_resolve') {
    return retryWorkspaceGoneError(params.retryOf, params.worktree, { effectsApplied: true })
      .message
  }
  return remote.lastError ?? `The worker server returned ${remote.state}.`
}

export function isKnownRemoteStartFailure(code: string): boolean {
  return [
    'invalid_argument',
    // Refused before the remote attached anything: the worker start failed.
    'selector_not_found',
    'worker_workspace_gone',
    'agent_unconfigured',
    'worktree_not_found_on_server',
    'terminal_worktree_mismatch',
    'terminal_busy',
    'capability_unsupported'
  ].includes(code)
}

type FederatedStartWorker = {
  dispatch_id: string
  state: string
  stage: string
  last_error: string | null
}

export function federatedFailedReceipt(
  worker: FederatedStartWorker,
  ids: { runId: string; taskId: string },
  server: { environmentId: string; name: string },
  outcome: {
    launch: OrchestrationWorkerLaunchReceipt
    setup?: { state: string }
    effects?: unknown[]
    residualResources?: unknown[]
    warning?: string
  }
): WorkerStartReceipt {
  const { warning, ...rest } = outcome
  return {
    ...ids,
    dispatchId: worker.dispatch_id,
    state: worker.state,
    stage: worker.stage,
    server: { environmentId: server.environmentId, name: server.name },
    failedStage: worker.stage,
    lastError: worker.last_error,
    ...rest,
    effects: rest.effects ?? [],
    residualResources: rest.residualResources ?? [],
    ...(warning ? { warning } : {})
  }
}

export function federatedUnknownReceipt(
  worker: FederatedStartWorker,
  taskId: string,
  serverName: string,
  launch: OrchestrationWorkerLaunchReceipt,
  warning?: string
): WorkerStartReceipt {
  return {
    taskId,
    dispatchId: worker.dispatch_id,
    state: 'outcome_unknown',
    stage: worker.stage,
    server: { name: serverName },
    launch,
    failedStage: worker.stage,
    lastError: worker.last_error,
    effects: [],
    residualResources: [],
    ...(warning ? { warning } : {}),
    nextCommands: [
      `orca orchestration worker-show --dispatch ${worker.dispatch_id} --json`,
      `orca orchestration worker-abandon --dispatch ${worker.dispatch_id} --json`
    ]
  }
}

export function remoteStartRefusedWithoutEffects(error: unknown): boolean {
  return (
    error instanceof OrchestrationError &&
    error.code !== 'operation_unknown' &&
    errorData(error)?.effectsApplied === false
  )
}
