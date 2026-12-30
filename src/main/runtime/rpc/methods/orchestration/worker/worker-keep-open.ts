import { localOrchestrationCliCommand } from '../../../../orchestration/workers/launch/orchestration-cli-command'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { defineOrchestrationMethod } from '../access/orchestration-method-access'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import type { WorkerObservationRuntime } from '../../../../orchestration/terminal-authority/release/worker-terminal-release-runtime'
import type { FederatedDispatchRow } from '../../../../orchestration/db/orchestration-records'
import { keptOpenStopRefusal } from '../../../../orchestration/db/worker-terminal/worker-terminal-user-keep'
import {
  keepPaneOpen,
  paneAutoCloseState
} from '../../../../orchestration/db/worker-terminal/worker-bound-terminals'
import { callFederatedWorkerShow } from './observation/worker-observation'
import { resolveStructuredWorkerIdentityForSession } from '../../../../orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import {
  OrchestrationWorkerKeepOpenParams,
  OrchestrationWorkerSubjectParams
} from '../../../../../../shared/rpc-contract/orchestration/orchestration-worker-release-params'
import { errorMessage } from '../../../../../../shared/errors/error-message'

export const ORCHESTRATION_WORKER_KEEP_OPEN_METHODS = [
  defineOrchestrationMethod({
    name: 'orchestration.workerAutoClose',
    access: {
      kind: 'reads',
      targets: { paneKey: 'worker', sessionId: 'worker', terminal: 'worker' }
    },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: OrchestrationWorkerSubjectParams,
    handler: (params, { runtime }) => {
      const paneKey = resolveWorkerPaneKey(runtime, params)
      const autoClose = paneKey
        ? paneAutoCloseState(
            runtime.parts.orchestration.getOrchestrationDb(),
            runtime.parts.workers,
            paneKey,
            true
          )
        : undefined
      const worker = autoClose !== undefined && !(autoClose && 'boundTo' in autoClose)
      if (autoClose?.kept && autoClose.retention) {
        return {
          autoClose: null,
          worker,
          cli: localOrchestrationCliCommand(),
          retention: autoClose.retention
        }
      }
      return { autoClose: autoClose ?? null, worker }
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.workerKeepOpen',
    access: {
      kind: 'writes',
      targets: { paneKey: 'worker', sessionId: 'worker', terminal: 'worker' }
    },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: OrchestrationWorkerKeepOpenParams,
    handler: (params, { runtime }) => {
      const paneKey = resolveWorkerPaneKey(runtime, params)
      if (!paneKey) {
        return { autoClose: null }
      }
      const db = runtime.parts.orchestration.getOrchestrationDb()
      if (params.keep) {
        keepPaneOpen(db, paneKey)
      } else {
        db.terminalListing.allowWorkerTerminalAutoClose(paneKey, (resource) =>
          runtime.parts.workers.isWorkerAgentInTurn(resource) ? null : Date.now()
        )
      }
      return { autoClose: paneAutoCloseState(db, runtime.parts.workers, paneKey) ?? null }
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.workerTerminalUserInput',
    access: {
      kind: 'writes',
      targets: { paneKey: 'worker', sessionId: 'worker', terminal: 'worker' }
    },
    permission: 'workspace',
    share: 'not-shared',
    // The worker's own host keeps it open and owns its countdown; older phones still report typing and viewing.
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: OrchestrationWorkerSubjectParams,
    // Older clients still report typing; only Keep open keeps a worker now, so this records nothing.
    handler: () => ({ changed: 0 })
  }),
  defineOrchestrationMethod({
    name: 'orchestration.workerChatTouch',
    access: {
      kind: 'writes',
      targets: { paneKey: 'worker', sessionId: 'worker', terminal: 'worker' }
    },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: OrchestrationWorkerSubjectParams,
    // Older clients still report viewing; answered like typing, without `pending`, so they stop retrying.
    handler: () => ({ changed: 0 })
  })
]

// Structured workers are named by session; their pane key is a credential the owning runtime resolves.
function resolveWorkerPaneKey(
  runtime: OrcaRuntimeService,
  params: { paneKey?: string; sessionId?: string; terminal?: string }
): string | null | undefined {
  if (params.sessionId) {
    // Durable identity, not live authority: a closing chat's tab must still be keepable.
    return resolveStructuredWorkerIdentityForSession(
      params.sessionId,
      runtime.parts.orchestration.getOrchestrationDb()
    )?.paneKey
  }
  return (
    params.paneKey ??
    (params.terminal ? runtime.parts.records.getTerminalPaneKey(params.terminal) : null)
  )
}

/** Stop changes this side before the worker's host can refuse a kept worker, so the host is asked first;
 *  without an answer nothing is stopped. Hosts that predate Keep open answer without `keptOpen`. */
export async function refuseFederatedStopWhileKeptOpen(
  runtime: WorkerObservationRuntime,
  federated: FederatedDispatchRow
): Promise<void> {
  const shown = await callFederatedWorkerShow(runtime, federated).catch((error: unknown) => {
    if (error instanceof OrchestrationError) {
      throw error
    }
    throw new OrchestrationError(
      'remote_runtime_unavailable',
      `Could not check whether the user kept Dispatch ${federated.dispatch_id} open on ${federated.environment_name}, so it was not stopped. Retry worker-stop. (${errorMessage(error)})`
    )
  })
  if (shown.keptOpen === true) {
    throw keptOpenStopRefusal(federated.dispatch_id)
  }
}
