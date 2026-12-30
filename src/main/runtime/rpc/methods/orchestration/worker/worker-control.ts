import { notShared, type RpcContext } from '../../../core'
import { cancelWorkerStartWait } from './start/readiness/worker-start-waits'
import type { z } from 'zod'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { OrchestrationWorkerReadResult } from '../../../../../../shared/orchestration/workers/orchestration-worker-output'
import { workerAbandonWarning } from './worker-abandon-warning'
import {
  exposeDispatchContext,
  readDispatchSuccessor
} from './observation/dispatch-context-exposure'
import { contextOnlyAbandonWarning } from '../../../../orchestration/workers/lifecycle/context-only-dispatch-release'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { defineOrchestrationMethod } from '../access/orchestration-method-access'
import {
  exposeObservation,
  exposeWorker,
  inspectWorkerTerminal,
  projectFleetWorker,
  readShownWorkerStatuses,
  showContextOnlyWorker
} from './observation/worker-observation'
import { resolvePinnedFederatedServer } from '../../../../orchestration/legacy-remote-home/pinned-federated-server'
import {
  readReleasingOrReleasedWorkerOutput,
  readSettledMissingWorkerOutput
} from './output/worker-archive-read'
import { readStructuredWorkerOutput } from '../structured-workers/orchestration-structured-worker-lifecycle'
import { releaseStructuredWorkerSession } from '../structured-workers/orchestration-structured-worker-session'
import { sessionIdFromStructuredWorkerIncarnation } from '../../../../orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import { readExactWorkerOutput } from './output/worker-output'
import { readWorkerToolCalls, unavailableToolCalls } from './observation/worker-tool-outcomes'
import { projectWorkerShowCustody } from './observation/worker-show-custody'
import {
  liveWorkerTerminalAutoReleaseAt,
  WORKER_SETTLED_STATE_SET
} from '../../../../orchestration/terminal-authority/release/worker-terminal-ownership'
import { failedWorkerStartHasOutput } from '../../../../orchestration/workers/turn-stops/failed-worker-start-report'
import { readFederatedWorkerOutput } from '../../../../orchestration/legacy-remote-home/federated-worker-read'
import { showFederatedWorker } from '../../../../orchestration/legacy-remote-home/federated-worker-show'
import { settleRestartCutStart } from '../../../../orchestration/workers/turn-stops/awaiting-worker-start-report'
import {
  WorkerDispatchParams,
  WorkerReadParams
} from '../../../../../../shared/rpc-contract/orchestration/orchestration-worker-control-params'

function toolOutcomeRestriction(
  { runtime, orchestrationCaller: caller }: RpcContext,
  runId: string
) {
  // Paired status reads are host-wide. Only attach tool outcomes for the Run the peer coordinates.
  if (caller?.kind === 'peer') {
    return caller.peerRun.run_id === runId
      ? null
      : 'A paired coordinator can only see tool outcomes for its own Run.'
  }
  return caller && runtime.parts.bots.lookAround.botOfLook(caller.sessionId) !== null
    ? 'Look Around can check worker status but cannot read the journal.'
    : null
}

export const ORCHESTRATION_WORKER_CONTROL_METHODS = [
  defineOrchestrationMethod({
    name: 'orchestration.workerShow',
    access: { kind: 'reads', targets: { dispatch: 'dispatch' } },
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: WorkerDispatchParams,
    handler: async (params, ctx) => {
      const { runtime } = ctx
      const db = runtime.parts.orchestration.getOrchestrationDb()
      const dispatch = db.dispatches.getDispatchContextById(params.dispatch)
      let worker = db.workerDispatches.getWorkerDispatch(params.dispatch)
      if (!dispatch) {
        throw new OrchestrationError(
          'dispatch_not_found',
          `Worker Dispatch ${params.dispatch} was not found.`
        )
      }
      const federated = db.federatedDispatches.getFederatedDispatch(params.dispatch)
      if (federated) {
        const remote = await showFederatedWorker({
          runtime,
          db,
          dispatchId: params.dispatch,
          dispatch,
          federated
        })
        return { ...remote, ...unavailableToolCalls('This worker runs on a paired server.') }
      }
      if (!worker) {
        return {
          ...(await showContextOnlyWorker(runtime, db, dispatch)),
          ...unavailableToolCalls('This dispatch has no supervised worker.')
        }
      }
      if (worker.state === 'starting') {
        worker = settleRestartCutStart(db, params.dispatch, runtime, runtime.parts.mail) ?? worker
      } else if (
        worker.state === 'stopping' &&
        worker.runtime_epoch &&
        worker.runtime_epoch !== runtime.parts.host.getRuntimeId()
      ) {
        worker = db.workerStops.markWorkerStopUnknown(
          params.dispatch,
          'The runtime restarted before worker-stop reached a terminal receipt.'
        )
      }
      const restriction = toolOutcomeRestriction(ctx, dispatch.run_id)
      const successor = await readDispatchSuccessor(db, params.dispatch)
      const observation = await inspectWorkerTerminal(runtime, db, params.dispatch)
      const statuses = await readShownWorkerStatuses(runtime, db, params.dispatch)
      const tools = restriction
        ? unavailableToolCalls(restriction)
        : await readWorkerToolCalls(runtime.parts.chatHost, db, dispatch, worker)
      // Both rows after the waits, so their states match.
      const shownDispatch = db.dispatches.getDispatchContextById(params.dispatch) ?? dispatch
      worker = db.workerDispatches.getWorkerDispatch(params.dispatch) ?? worker
      const resource = db.workerTerminals.getWorkerTerminalResourceByOwner(params.dispatch)
      return {
        dispatch: { ...exposeDispatchContext(shownDispatch), ...successor },
        worker: exposeWorker(worker),
        ...tools,
        ...projectWorkerShowCustody(runtime, db, params.dispatch, resource, statuses),
        terminal: observation.exact ? observation.terminal : null,
        observation: exposeObservation(observation),
        autoReleaseAt: liveWorkerTerminalAutoReleaseAt(resource),
        coordinatedFrom: db.peerRuns.getPeerRun(dispatch.run_id)?.home_label ?? null
      }
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.workerRead',
    access: { kind: 'reads', targets: { dispatch: 'dispatch' } },
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: WorkerReadParams,
    handler: async (params, { runtime }) => {
      const db = runtime.parts.orchestration.getOrchestrationDb()
      const dispatch = db.dispatches.getDispatchContextById(params.dispatch)
      const worker = db.workerDispatches.getWorkerDispatch(params.dispatch)
      // A start that never ran in a terminal has only its failure, on any host.
      if (worker?.state === 'failed' && !failedWorkerStartHasOutput(db, worker, dispatch)) {
        throw new OrchestrationError(
          'worker_never_started',
          `Worker Dispatch ${params.dispatch} never started: ${worker.last_error ?? 'its start failed'}`
        )
      }
      const federated = db.federatedDispatches.getFederatedDispatch(params.dispatch)
      if (federated) {
        const server = await resolvePinnedFederatedServer(runtime, federated)
        return readFederatedWorkerOutput({
          runtime,
          db,
          server,
          federated,
          dispatchId: params.dispatch,
          source: params.source,
          cursor: params.cursor,
          limit: params.limit
        })
      }
      if (!dispatch) {
        throw new OrchestrationError(
          'dispatch_not_found',
          `Dispatch ${params.dispatch} was not found.`
        )
      }
      // Two verdicts: status.liveness is the output source's, the projection is the agent's.
      const output = await readLocalWorkerOutput(runtime, params, dispatch, worker)
      const statuses = await readShownWorkerStatuses(runtime, db, params.dispatch)
      return {
        ...output,
        projection: projectFleetWorker(runtime, db, params.dispatch, { statuses })
      }
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.workerAbandon',
    access: { kind: 'writes', targets: { dispatch: 'dispatch' } },
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: WorkerDispatchParams,
    handler: (params, { runtime, orchestrationCaller, orchestrationCompatibilityEvidence }) => {
      const db = runtime.parts.orchestration.getOrchestrationDb()
      // Session identity wins; a terminal-only caller is identified by its launch evidence and pane.
      const caller = orchestrationCaller
        ? { handle: orchestrationCaller.address, paneKey: orchestrationCaller.paneKey }
        : orchestrationCompatibilityEvidence?.terminalHandle
          ? {
              handle: orchestrationCompatibilityEvidence.terminalHandle,
              paneKey:
                runtime.parts.records.getTerminalPaneKey(
                  orchestrationCompatibilityEvidence.terminalHandle
                ) ?? orchestrationCompatibilityEvidence.paneKey
            }
          : null
      if (
        caller &&
        db.dispatchLookup.isDispatchMessageSender({
          dispatchId: params.dispatch,
          handle: caller.handle,
          paneKey: caller.paneKey
        })
      ) {
        throw new OrchestrationError(
          'invalid_argument',
          `You cannot abandon Dispatch ${params.dispatch} while you are working it. Report to its coordinator instead. No effects were applied.`,
          { effectsApplied: false, dispatchId: params.dispatch }
        )
      }
      const abandoned = db.workerAbandonment.abandonWorkerDispatch(
        params.dispatch,
        runtime.parts.host.getRuntimeId(),
        // Why: only a session caller is verified; terminal env could name anyone.
        orchestrationCaller?.address
      )
      cancelWorkerStartWait(params.dispatch)
      // Mail still queued as cards for the abandoned Dispatch must not run.
      runtime.parts.mail.withdrawStaleChatMail([`dispatch:${params.dispatch}`])
      if (abandoned.disposition === 'context_only') {
        if (!abandoned.alreadySettled) {
          runtime.parts.mail.notifyMessageArrived(`dispatch:${params.dispatch}`, 'status')
        }
        return {
          dispatchId: params.dispatch,
          state: abandoned.state,
          alreadySettled: abandoned.alreadySettled,
          stale: !abandoned.releasedCurrentTask,
          processAction: 'none',
          warning: contextOnlyAbandonWarning(abandoned),
          residualResources: []
        }
      }
      const worker = abandoned.worker
      if (abandoned.disposition === 'abandoned') {
        // Only the worker's own Dispatch settles the worker; a side task's parked mail stays.
        releaseStructuredWorkerSession(
          sessionIdFromStructuredWorkerIncarnation(
            db.dispatches.getDispatchContextById(params.dispatch)?.process_incarnation
          ),
          runtime.parts.mail
        )
        runtime.parts.mail.notifyMessageArrived(`dispatch:${params.dispatch}`, 'status')
      }
      // A later worker may have taken over this terminal: never name it for closing then.
      const agentMayRun =
        abandoned.disposition === 'abandoned' ||
        (abandoned.disposition === 'already_abandoned' &&
          worker.agent_terminal_handle !== null &&
          db.dispatchLookup.getLatestDispatchForTerminal(worker.agent_terminal_handle)?.id ===
            params.dispatch)
      return {
        dispatchId: params.dispatch,
        state: worker.state,
        alreadySettled: abandoned.disposition !== 'abandoned',
        // Kept for --json readers: this attempt was no longer current, as main reported it.
        stale: abandoned.superseded || abandoned.disposition === 'already_settled',
        processAction: 'none',
        agentTerminalHandle: agentMayRun ? (worker.agent_terminal_handle ?? undefined) : undefined,
        warning: agentMayRun
          ? workerAbandonWarning({
              dispatchId: params.dispatch,
              agentHandle: worker.agent_terminal_handle,
              environment:
                orchestrationCaller?.kind === 'peer'
                  ? '<its server>'
                  : db.federatedDispatches.getFederatedDispatch(params.dispatch)?.environment_id
            })
          : `The worker was already ${worker.state}; its terminal was left open and no process changed.`,
        residualResources: JSON.parse(worker.residual_resources) as unknown[]
      }
    }
  })
]

/** Every local read source (archive, chat, terminal) returns here, so one projection decorates them all. */
async function readLocalWorkerOutput(
  runtime: OrcaRuntimeService,
  params: z.infer<typeof WorkerReadParams>,
  dispatch: NonNullable<ReturnType<OrchestrationDb['dispatches']['getDispatchContextById']>>,
  worker: ReturnType<OrchestrationDb['workerDispatches']['getWorkerDispatch']>
): Promise<OrchestrationWorkerReadResult> {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const terminalHandle = worker?.agent_terminal_handle ?? dispatch.assignee_handle
  if (!terminalHandle) {
    throw new OrchestrationError(
      'dispatch_not_found',
      `Worker Dispatch ${params.dispatch} has no agent terminal.`
    )
  }
  const { dispatch: dispatchId, source, cursor, limit } = params
  const workerState = worker?.state ?? 'unsupervised'
  const readCommon = { dispatchId, workerState, source, cursor, limit }
  const resource = db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)
  if (resource && ['releasing', 'unknown', 'released'].includes(resource.release_state)) {
    return readReleasingOrReleasedWorkerOutput({ runtime, db, resource, ...readCommon })
  }
  const observation = await inspectWorkerTerminal(runtime, db, dispatchId)
  if (!observation.exact) {
    const fallback =
      resource && WORKER_SETTLED_STATE_SET.has(workerState) && observation.status === 'missing'
        ? await readSettledMissingWorkerOutput({ db, resource, ...readCommon })
        : null
    if (fallback) {
      return fallback
    }
    throw new OrchestrationError(
      'worker_identity_changed',
      `Worker Dispatch ${dispatchId} no longer resolves to its exact process.`
    )
  }
  // Read through the handle inspectWorkerTerminal proved live, including incarnation-fenced remints.
  const liveHandle = observation.terminalHandle ?? terminalHandle
  const structured = await readStructuredWorkerOutput({
    db,
    ...readCommon,
    // Reuse observation: reading a journal proves host installation, never provider-child liveness.
    liveness:
      observation.status === 'live' || observation.status === 'exited'
        ? observation.status
        : 'unverifiable'
  })
  if (structured) {
    return structured
  }
  const output = await readExactWorkerOutput({
    runtime,
    terminalHandle: liveHandle,
    terminalStatus:
      observation.status === 'exited'
        ? 'exited'
        : observation.status === 'unverifiable'
          ? 'unknown'
          : 'running',
    terminalLiveness:
      observation.status === 'unverifiable'
        ? 'unverifiable'
        : observation.status === 'exited'
          ? 'exited'
          : 'live',
    attachedAt: worker?.created_at ?? dispatch.dispatched_at ?? dispatch.created_at,
    ...readCommon
  })
  const afterRead = await inspectWorkerTerminal(runtime, db, dispatchId)
  if (!afterRead.exact) {
    throw new OrchestrationError(
      'worker_identity_changed',
      `Worker Dispatch ${dispatchId} changed process while output was read.`
    )
  }
  return output
}
