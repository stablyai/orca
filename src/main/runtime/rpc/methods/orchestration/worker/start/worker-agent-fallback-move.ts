import { ORCA_SESSION_ADDRESS_PREFIX } from '../../../../../../../shared/agent-session/identity/orca-session-address-prefix'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import type { OrchestrationSessionCaller } from '../../../../../orchestration/addressing/orchestration-caller-identity'
import { resolveOrcaSessionParty } from '../../../../../orchestration/addressing/orchestration-party'
import type { DispatchContextRow } from '../../../../../orchestration/db/orchestration-records'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import { dispatchReportMailbox } from '../../../../../orchestration/workers/reports/dispatch-report-mailbox'
import { escalateWorkerFailure } from '../../../../../orchestration/workers/reports/worker-failure-escalation'
import {
  planWorkerAgentFallback,
  type WorkerAgentFallbackMove
} from '../../../../../orchestration/workers/turn-stops/worker-agent-fallback-handoff'
import { stopReportId } from '../../../../../orchestration/workers/turn-stops/worker-turn-stop-report'
import { readActingSessionRecord } from '../../../../orchestration/callers/orchestration-session-caller'
import { startWorker } from '../worker-start-method'
import { stopWorkerAndHelpers } from '../worker-stop'
import { WORKER_AGENT_UNAVAILABLE } from './launch/worker-agent-host-preflight'
import type { WorkerStartInput } from './worker-start-input'

const TRIGGER_WORDS = {
  'usage-limit': 'hit a usage, quota or rate limit',
  'sign-in': 'is waiting on a sign-in'
} as const

/** Stops the limited or signed-out worker and starts its Task on the first fallback agent that starts,
 *  in the same workspace, as its creator retrying it would. */
export async function moveWorkerToFallbackAgent(
  runtime: OrcaRuntimeService,
  move: WorkerAgentFallbackMove
): Promise<void> {
  const { dispatch, stop } = move
  const from = creatorAddress(dispatch)
  const db = runtime.getOrchestrationDb()
  // The move runs later than the stop it answers: a worker stopped or settled since stays put.
  const current = db.getDispatchContextById(dispatch.id)
  if (!from || !current || !planWorkerAgentFallback(db, current, stop)) {
    move.report()
    return
  }
  const stopped = await stopWorkerAndHelpers(runtime, dispatch.id, undefined).catch(
    (error: unknown) => {
      console.warn('[orchestration] could not stop a worker to move it on', dispatch.id, error)
      return null
    }
  )
  if (stopped?.state !== 'stopped' || stopped.alreadySettled) {
    // Still running, kept open, or stopped by someone else: its creator hears of the stop as before.
    move.report()
    return
  }
  const orchestrationCaller = await creatorSession(runtime, dispatch)
  const refusals: string[] = []
  for (const [index, agent] of move.candidates.entries()) {
    const params: WorkerStartInput = {
      from,
      run: dispatch.run_id,
      task: dispatch.task_id,
      retryOf: dispatch.id,
      agent,
      fallbackAgents: move.candidates.slice(index + 1),
      agentFallbackFrom: {
        fromDispatchId: dispatch.id,
        fromAgent: move.fromAgent,
        trigger: move.trigger,
        ran: [...move.ran, agent]
      }
    }
    try {
      const receipt = await startWorker(params, {
        runtime,
        orchestrationMutation: undefined,
        orchestrationCaller
      })
      const failure = failedStart(receipt)
      if (failure === undefined) {
        tellCreator(runtime, move, { agent, receipt, refusals })
        return
      }
      // A start that went this far may hold the Task, so no other agent starts after it.
      refusals.push(`${agent}: ${failure}`)
      break
    } catch (error) {
      refusals.push(`${agent}: ${error instanceof Error ? error.message : String(error)}`)
      // Only a start that changed nothing leaves the Task free for the next agent.
      if (!startChangedNothing(error)) {
        break
      }
    }
  }
  escalateWorkerFailure(
    runtime.getOrchestrationDb(),
    dispatch,
    {
      id: stopReportId(dispatch.id, 'agent-fallback-failed'),
      from: stop.from,
      mailbox: () => dispatchReportMailbox(runtime.getOrchestrationDb(), dispatch),
      describe: (task) => ({
        subject: 'Worker could not move to a fallback agent',
        body: `Worker ${stop.from} on ${move.fromAgent ?? 'its agent'} ${TRIGGER_WORDS[move.trigger]} on task ${task}. Orca stopped it to start the task on its fallback agents, and none is known to have started (${refusals.join('; ')}). Start it again with worker-start --task ${dispatch.task_id} --retry-of ${dispatch.id} --agent <agent>, or tell the user.`
      }),
      payload: {
        taskId: dispatch.task_id,
        dispatchId: dispatch.id,
        handle: stop.from,
        agentFallback: { fromAgent: move.fromAgent, trigger: move.trigger, refusals }
      }
    },
    (handle, type) => runtime.notifyMessageArrived(handle, type)
  )
}

function tellCreator(
  runtime: OrcaRuntimeService,
  move: WorkerAgentFallbackMove,
  started: { agent: string; receipt: unknown; refusals: string[] }
): void {
  const { dispatch, stop } = move
  const db = runtime.getOrchestrationDb()
  const next = receiptDispatchId(started.receipt)
  const skipped = started.refusals.length
    ? ` Agents before it could not start (${started.refusals.join('; ')}).`
    : ''
  escalateWorkerFailure(
    db,
    dispatch,
    {
      id: stopReportId(dispatch.id, 'agent-fallback'),
      from: stop.from,
      mailbox: () => dispatchReportMailbox(db, dispatch),
      describe: (task) => ({
        subject: `Worker moved to fallback agent ${started.agent}`,
        body: `Worker ${stop.from} on ${move.fromAgent ?? 'its agent'} ${TRIGGER_WORDS[move.trigger]}, so Orca stopped it and started task ${task} on ${started.agent}${next ? ` as Dispatch ${next}` : ''}, in the same workspace.${skipped} Its report comes from that worker.`
      }),
      payload: {
        taskId: dispatch.task_id,
        dispatchId: dispatch.id,
        handle: stop.from,
        agentFallback: {
          fromAgent: move.fromAgent,
          agent: started.agent,
          trigger: move.trigger,
          ...(next ? { dispatchId: next } : {})
        }
      },
      notice: true
    },
    (handle, type) => runtime.notifyMessageArrived(handle, type)
  )
}

function creatorAddress(dispatch: DispatchContextRow): string | null {
  return dispatch.creator_orca_session_id
    ? `${ORCA_SESSION_ADDRESS_PREFIX}${dispatch.creator_orca_session_id}`
    : dispatch.creator_handle
}

/** A chat creator starts the worker as it would have; one no longer live acts by its address alone. */
async function creatorSession(
  runtime: OrcaRuntimeService,
  dispatch: DispatchContextRow
): Promise<OrchestrationSessionCaller | undefined> {
  if (!dispatch.creator_orca_session_id) {
    return undefined
  }
  try {
    const { sessionId, record } = await readActingSessionRecord(
      runtime,
      dispatch.creator_orca_session_id,
      'orchestration.workerStart'
    )
    return Object.freeze({
      ...resolveOrcaSessionParty(sessionId, runtime.getOrchestrationDb()),
      sessionId,
      workspaceId: record.location.workspaceId
    })
  } catch {
    return undefined
  }
}

function startChangedNothing(error: unknown): boolean {
  if (!(error instanceof OrchestrationError)) {
    return false
  }
  // Agent checks run before any effect, whether or not their refusal says so.
  if (error.code === 'agent_unconfigured' || error.code === WORKER_AGENT_UNAVAILABLE) {
    return true
  }
  const { data } = error
  return (
    typeof data === 'object' &&
    data !== null &&
    'effectsApplied' in data &&
    data.effectsApplied === false
  )
}

/** Why a start that returned a receipt did not start its worker; undefined when it did. */
function failedStart(receipt: unknown): string | undefined {
  if (!receipt || typeof receipt !== 'object') {
    return 'the start returned no receipt'
  }
  const state = 'state' in receipt ? receipt.state : undefined
  if (state !== 'failed' && state !== 'outcome_unknown' && !('failedStage' in receipt)) {
    return undefined
  }
  const lastError =
    'lastError' in receipt && typeof receipt.lastError === 'string' ? receipt.lastError : undefined
  return `start ${typeof state === 'string' ? state.replaceAll('_', ' ') : 'failed'}${lastError ? ` (${lastError})` : ''}`
}

function receiptDispatchId(receipt: unknown): string | undefined {
  return receipt &&
    typeof receipt === 'object' &&
    'dispatchId' in receipt &&
    typeof receipt.dispatchId === 'string'
    ? receipt.dispatchId
    : undefined
}
