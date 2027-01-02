import { ORCA_SESSION_ADDRESS_PREFIX } from '#shared/agent-session/identity/orca-session-address-prefix'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import type { OrchestrationSessionCaller } from '../../../../../orchestration/addressing/orchestration-caller-identity'
import { resolveOrcaSessionParty } from '../../../../../orchestration/addressing/orchestration-party'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import type { DispatchContextRow } from '../../../../../orchestration/db/orchestration-records'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import type {
  WorkerFallbackOutcome,
  WorkerFallbackResult
} from '../../../../../orchestration/db/worker-presence/worker-fallback-result-store'
import {
  planWorkerAgentFallback,
  type WorkerAgentFallbackMove
} from '../../../../../orchestration/workers/turn-stops/worker-agent-fallback-handoff'
import { writeWorkerFallbackResult } from '../../../../../orchestration/workers/turn-stops/worker-agent-fallback-result'
import { readWorkerModelWaitStall } from '../../../../../orchestration/workers/turn-stops/worker-model-wait-stalls'
import { readActingSessionRecord } from '../../../../orchestration/callers/orchestration-session-caller'
import { startWorker } from '../worker-start-method'
import { stopWorkerAndHelpers, stopWorkerToReplace, withStoppedHelpers } from '../worker-stop'
import { watchReplacedWorkerStops } from '../stop/replaced-worker-stop-watch'
import { WORKER_AGENT_UNAVAILABLE } from './launch/worker-agent-host-preflight'
import { releaseFailedWorkerTerminalBeforeRetry } from '../release/retried-worker-terminal-release'
import type { WorkerStartInput } from './worker-start-input'
import { workerFallbackFields } from '#shared/orchestration/workers/worker-agent-fallback'
import type { WorkerStopReceipt } from '#shared/orchestration/workers/orchestration-worker-stop-receipt'
import { errorMessage } from '#shared/errors/error-message'
import { formatFallbackEntry } from '#shared/bots/fallback/fallback-agent-entry-spec'

/** Stops the limited or signed-out worker and starts its Task on the first fallback agent that starts,
 *  in the same workspace, as its creator retrying it would. */
export async function moveWorkerToFallbackAgent(
  runtime: OrcaRuntimeService,
  move: WorkerAgentFallbackMove
): Promise<void> {
  const stops = watchReplacedWorkerStops(runtime, move.dispatch.id, move.movedFrom)
  try {
    await moveUnlessStopped(runtime, move, stops.cancelled)
  } finally {
    stops.done()
  }
}

async function moveUnlessStopped(
  runtime: OrcaRuntimeService,
  move: WorkerAgentFallbackMove,
  cancelled: () => boolean
): Promise<void> {
  const { dispatch, stop } = move
  const from = creatorAddress(dispatch)
  const db = runtime.parts.orchestration.getOrchestrationDb()
  // The move runs later than the stop it answers: a worker stopped, settled or resumed since stays put.
  const current = db.dispatches.getDispatchContextById(dispatch.id)
  // A hang counts only while its silence lasts: output or a planned sleep since then keeps the worker.
  const resumed =
    (move.trigger === 'hung' && readWorkerModelWaitStall(dispatch.id) === undefined) ||
    (move.presence !== undefined && move.presence.current() !== move.presence.generation)
  if (!from || !current || resumed || !planWorkerAgentFallback(db, current, stop)) {
    move.report()
    return
  }
  const result: WorkerFallbackResult = {
    from: stop.from,
    fromAgent: move.fromAgent,
    trigger: move.trigger,
    ended: move.ended
  }
  const stopAsked = () => (cancelled() ? { cancelled: true as const } : {})
  // Saved before anything changes: a restart from here on still owes the creator the result.
  if (!move.released?.()) {
    db.fallbackResults.save(dispatch.id, { ...result, ...stopAsked() })
  }
  const tell = (outcome: WorkerFallbackOutcome): void => {
    const told = { outcome, ...stopAsked() }
    try {
      db.fallbackResults.update(dispatch.id, told)
    } catch (error) {
      // The mail may still go out; after a restart the outcome is read from the Dispatches.
      console.warn('[orchestration] could not save a worker fallback result', dispatch.id, error)
    }
    move.deliver(() =>
      writeWorkerFallbackResult(db, dispatch, { ...result, ...told }, (handle, type) =>
        runtime.parts.mail.notifyMessageArrived(handle, type)
      )
    )
  }
  // A worker that already ended failed its Dispatch on its own: there is nothing to stop.
  const stopped = move.ended
    ? null
    : await stopWorkerToReplace(runtime, dispatch.id, undefined).catch((error: unknown) => {
        console.warn('[orchestration] could not stop a worker to move it on', dispatch.id, error)
        return null
      })
  if (!move.ended && (stopped?.state !== 'stopped' || stopped.alreadySettled)) {
    // Still running, kept open, or stopped by someone else: its creator hears of the stop as before.
    move.report()
    return
  }
  // A start that never got ready may still run its agent, which must be gone before another starts.
  if (
    move.ended &&
    stop.reason === 'never-ready' &&
    !(await releaseFailedWorkerTerminalBeforeRetry(runtime, db, dispatch.id))
  ) {
    move.report()
    return
  }
  const running = helpersNotStopped(stopped ?? (await stopEndedWorkerHelpers(runtime, dispatch.id)))
  if (running.length > 0) {
    // A helper may still write in the workspace, so no backup starts beside it.
    tell({ kind: 'helpers', running })
    return
  }
  const orchestrationCaller = await creatorSession(runtime, dispatch)
  const refusals: string[] = []
  let failedReceipt: unknown
  for (const [index, entry] of move.candidates.entries()) {
    if (cancelled()) {
      // Someone stopped this worker for good while Orca was replacing it.
      move.report()
      return
    }
    const agent = formatFallbackEntry(entry)
    const rest = workerFallbackFields(move.candidates.slice(index + 1))
    const params: WorkerStartInput = {
      from,
      run: dispatch.run_id,
      task: dispatch.task_id,
      retryOf: dispatch.id,
      // The entry's model and effort, or none: a named model keeps the retry from inheriting one.
      agent: entry.agent,
      ...(entry.model ? { model: entry.model } : {}),
      ...(entry.model && entry.effort ? { effort: entry.effort } : {}),
      fallbackAgents: rest.fallbackAgents ?? [],
      ...(rest.fallbackEntries ? { fallbackEntries: rest.fallbackEntries } : {}),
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
      // An unconfirmed start may still run its agent, so a cancelled move stops that one too.
      const mayRun = failure === undefined || receiptState(receipt) === 'outcome_unknown'
      const unwanted = mayRun && cancelled()
      if (unwanted && (await stopReplacement(runtime, receipt))) {
        move.report()
        return
      }
      if (failure === undefined && !unwanted) {
        const next = receiptDispatchId(receipt)
        // The new worker already runs: only this status is retried, never the stop or the start.
        tell({ kind: 'moved', agent, ...(next ? { dispatchId: next } : {}), refusals })
        return
      }
      // A start that went this far may hold the Task, so no other agent starts after it.
      refusals.push(
        `${agent}: ${failure ?? 'someone stopped the worker while this one started, and Orca could not confirm this one stopped too'}`
      )
      failedReceipt = receipt
      break
    } catch (error) {
      refusals.push(`${agent}: ${errorMessage(error)}`)
      // Only a start that changed nothing leaves the Task free for the next agent.
      if (!startChangedNothing(error)) {
        break
      }
    }
  }
  const attempt = attemptedDispatch(db, dispatch, failedReceipt)
  tell({ kind: 'failed', refusals, ...(attempt ? { attempt } : {}) })
}

/** A worker that ended on its own may leave helpers running; they stop before a backup starts. */
function stopEndedWorkerHelpers(
  runtime: OrcaRuntimeService,
  dispatchId: string
): Promise<WorkerStopReceipt> {
  const ended: WorkerStopReceipt = {
    dispatchId,
    state: 'failed',
    alreadySettled: true,
    processAction: 'none'
  }
  return withStoppedHelpers(runtime, dispatchId, undefined, ended).catch((error: unknown) => ({
    ...ended,
    helperStopError: errorMessage(error)
  }))
}

/** Stops a replacement that started while someone stopped the worker it replaces; true once proven. */
async function stopReplacement(runtime: OrcaRuntimeService, receipt: unknown): Promise<boolean> {
  const id = receiptDispatchId(receipt)
  if (!id) {
    return false
  }
  const stopped = await stopWorkerAndHelpers(runtime, id, undefined).catch((error: unknown) => {
    console.warn('[orchestration] could not stop a cancelled fallback worker', id, error)
    return null
  })
  return stopped?.state === 'stopped' && helpersNotStopped(stopped).length === 0
}

/** Each helper whose stop is not confirmed, and why; any of them may still be working. An abandoned
 *  one is settled, but nothing proved its agent stopped. */
function helpersNotStopped(receipt: WorkerStopReceipt): string[] {
  const running = (receipt.helpers ?? [])
    .filter(
      (helper) =>
        helper.state === 'abandoned' ||
        (helper.outcome !== 'stopped' && helper.outcome !== 'already_finished')
    )
    .map((helper) => {
      const what = helper.state === 'abandoned' ? 'abandoned' : helper.outcome.replaceAll('_', ' ')
      return `${helper.dispatchId}: ${what}${helper.lastError ? ` (${helper.lastError})` : ''}`
    })
  return receipt.helperStopError ? [...running, receipt.helperStopError] : running
}

type AttemptedDispatch = Extract<WorkerFallbackOutcome, { kind: 'failed' }>['attempt']

/** The fallback start that became the Task's latest attempt, if any did, and whether it is known
 *  failed or broke the Task's circuit. */
function attemptedDispatch(
  db: OrchestrationDb,
  dispatch: DispatchContextRow,
  receipt: unknown
): AttemptedDispatch {
  const fromReceipt = receiptDispatchId(receipt)
  if (fromReceipt && fromReceipt !== dispatch.id) {
    return {
      id: fromReceipt,
      failed: receiptState(receipt) === 'failed',
      ...(receiptCircuitBroken(receipt) ? { circuitBroken: true as const } : {})
    }
  }
  const latest = db.dispatches.getDispatchContext(dispatch.task_id)
  return latest && latest.id !== dispatch.id ? { id: latest.id, failed: false } : undefined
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
      ...resolveOrcaSessionParty(sessionId, runtime.parts.orchestration.getOrchestrationDb()),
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
  const state = receiptState(receipt)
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

function receiptCircuitBroken(receipt: unknown): boolean {
  return Boolean(
    receipt &&
    typeof receipt === 'object' &&
    'circuitBroken' in receipt &&
    receipt.circuitBroken === true
  )
}

function receiptState(receipt: unknown): unknown {
  return receipt && typeof receipt === 'object' && 'state' in receipt ? receipt.state : undefined
}
