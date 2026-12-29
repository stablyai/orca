import { randomUUID } from 'node:crypto'
import { afterWorkerStartWait } from './start/readiness/worker-start-waits'
import { isWorkerAwaitingAgent } from '../../../../orchestration/db/worker-dispatch/worker-awaiting-agent-stage'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { defineOrchestrationMethod } from '../access/orchestration-method-access'
import { mapWithConcurrency } from '../../../../../../shared/concurrency/map-with-concurrency'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { WORKER_SETTLED_STATES } from '../../../../orchestration/terminal-authority/release/worker-terminal-ownership'
import { WorkerDispatchParams } from '../../../../../../shared/rpc-contract/orchestration/orchestration-worker-stop-params'
import type {
  HelperStopOutcome,
  WorkerStopReceipt
} from '../../../../../../shared/orchestration/workers/orchestration-worker-stop-receipt'
import type { WorkerStopOptions } from '../../../../orchestration/db/worker-dispatch/worker-dispatch-stop'
import { isUserKeptWorkerTerminalOwner } from '../../../../orchestration/db/worker-terminal/worker-terminal-user-keep'
import { errorMessage } from '../../../../../../shared/errors/error-message'
import { stopSingleWorker, type StopMutation } from './stop/single-worker-stop'
import { settleRestartCutStart } from '../../../../orchestration/workers/turn-stops/awaiting-worker-start-report'
import { closeStoppedWorkerTerminals } from './release/worker-bound-terminal-close'

export const ORCHESTRATION_WORKER_STOP_METHODS = [
  defineOrchestrationMethod({
    name: 'orchestration.workerStop',
    access: { kind: 'writes', targets: { dispatch: 'dispatch' } },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: WorkerDispatchParams,
    handler: (params, { runtime, orchestrationMutation }) =>
      stopWorkerAndHelpers(runtime, params.dispatch, orchestrationMutation)
  })
]

/** Stopping a worker stops every helper under it; a kept-open helper is reported, not refused. */
export function stopWorkerAndHelpers(
  runtime: OrcaRuntimeService,
  dispatchId: string,
  mutation: StopMutation,
  options: WorkerStopOptions = {}
): Promise<WorkerStopReceipt> {
  return dedupeWorkerStop(runtime, dispatchId, options, async () => {
    const stopped = await stopSingleWorker(runtime, dispatchId, mutation, options)
    const db = runtime.parts.orchestration.getOrchestrationDb()
    // An unproven stop whose process is gone ends its worker as abandoned.
    const ended =
      stopped.state === 'stopped' ||
      db.workerDispatches.getWorkerDispatch(dispatchId)?.state === 'abandoned'
    const tabStays = options.evenIfKept && isUserKeptWorkerTerminalOwner(db, dispatchId)
    if (ended && !stopped.alreadySettled && !tabStays) {
      await closeStoppedWorkerTerminals(runtime, db, dispatchId)
    }
    return withStoppedHelpers(runtime, dispatchId, mutation, stopped, options)
  })
}

/** A chat still using tokens is still running, whatever an earlier unproven stop concluded. */
export function stopWorkerAtTokenLimit(
  runtime: OrcaRuntimeService,
  dispatchId: string
): Promise<WorkerStopReceipt> {
  // A new ID per try: a server replays the first answer to a repeated one, an unproven stop included.
  const mutation = { requestId: `token-limit:${randomUUID()}` }
  return stopWorkerAndHelpers(runtime, dispatchId, mutation, {
    retryUnproven: true,
    evenIfKept: true
  })
}

/** Runs after the creator's fence commits, so a helper started later was refused, or is stopped when its start finishes. */
export async function withStoppedHelpers(
  runtime: OrcaRuntimeService,
  creatorDispatchId: string,
  mutation: StopMutation,
  receipt: WorkerStopReceipt,
  { retryUnproven }: WorkerStopOptions = {}
): Promise<WorkerStopReceipt> {
  const helpers = [
    ...(receipt.helpers ?? []),
    ...(await stopHelpers(runtime, creatorDispatchId, mutation, { retryUnproven }))
  ]
  return helpers.length ? { ...receipt, helpers } : receipt
}

async function stopHelpers(
  runtime: OrcaRuntimeService,
  creatorDispatchId: string,
  mutation: StopMutation,
  // Never `evenIfKept`: only the limited worker's own tokens are counted.
  options: Pick<WorkerStopOptions, 'retryUnproven'>
): Promise<HelperStopOutcome[]> {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const outcomes = await mapWithConcurrency(
    db.workerStops.listHelperDispatchIds(creatorDispatchId),
    8,
    async (dispatchId): Promise<HelperStopOutcome[]> => {
      const helper = { dispatchId, creatorDispatchId }
      // A runtime that restarted mid-start never finishes it; settle it as worker-show does, then stop it.
      const worker = settleRestartCutStart(db, dispatchId, runtime, runtime.parts.mail)
      const state = worker?.state
      // One still waiting on its agent has typed nothing, and no start receipt will stop it later.
      if (state === 'starting' && !isWorkerAwaitingAgent(worker)) {
        return [
          { ...helper, outcome: 'starting', state },
          ...(await stopHelpers(runtime, dispatchId, mutation, options))
        ]
      }
      try {
        const receipt = await stopWorkerAndHelpers(
          runtime,
          dispatchId,
          helperMutation(mutation, dispatchId),
          options
        )
        // A helper whose host could not stop its own helpers is not done, settled or not.
        const outcome = receipt.helperStopError
          ? 'unconfirmed'
          : receipt.alreadySettled
            ? 'already_finished'
            : receipt.state === 'stopped'
              ? 'stopped'
              : 'unconfirmed'
        const lastError = receipt.helperStopError ?? receipt.lastError
        return [
          { ...helper, outcome, state: receipt.state, ...(lastError ? { lastError } : {}) },
          ...(receipt.helpers ?? [])
        ]
      } catch (error) {
        if (error instanceof OrchestrationError && error.code === 'terminal_kept_open') {
          // The user keeps this helper, so the helpers working for it keep running too.
          return [
            { ...helper, outcome: 'kept_open', state },
            ...listUnderKeptOpen(db, dispatchId, dispatchId)
          ]
        }
        const lastError = errorMessage(error)
        return [
          { ...helper, outcome: 'unconfirmed', state, lastError },
          ...(await stopHelpers(runtime, dispatchId, mutation, options))
        ]
      }
    }
  )
  return outcomes.flat()
}

function listUnderKeptOpen(
  db: OrchestrationDb,
  creatorDispatchId: string,
  keptOpenBy: string
): HelperStopOutcome[] {
  return db.workerStops.listHelperDispatchIds(creatorDispatchId).flatMap((dispatchId) => {
    const state = db.workerDispatches.getWorkerDispatch(dispatchId)?.state
    const finished = state !== undefined && WORKER_SETTLED_STATES.includes(state)
    return [
      finished
        ? { dispatchId, creatorDispatchId, outcome: 'already_finished' as const, state }
        : { dispatchId, creatorDispatchId, outcome: 'kept_open' as const, keptOpenBy, state },
      ...listUnderKeptOpen(db, dispatchId, keptOpenBy)
    ]
  })
}

function helperMutation(mutation: StopMutation, dispatchId: string): StopMutation {
  return mutation && { ...mutation, requestId: `${mutation.requestId}:${dispatchId}` }
}

/** Stops a helper whose start ended after worker-stop fenced its creator, which listed it as starting. */
export async function stopHelperAfterStart(
  runtime: OrcaRuntimeService,
  startReceipt: unknown,
  mutation: StopMutation
): Promise<void> {
  const dispatchId =
    startReceipt && typeof startReceipt === 'object' && 'dispatchId' in startReceipt
      ? startReceipt.dispatchId
      : undefined
  if (typeof dispatchId !== 'string') {
    return
  }
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const creator = db.dispatches.getDispatchContextById(dispatchId)?.creator_dispatch_id
  if (!creator || !db.workerStops.isWorkerStopRequested(creator)) {
    // A start still waiting on its agent hands over later, maybe after its creator's stop listed it.
    afterWorkerStartWait(dispatchId, 'helper-stop', () => {
      void stopHelperAfterStart(runtime, startReceipt, mutation)
    })
    return
  }
  // A start that already settled is skipped by the single stop; its helpers still stop.
  // Its creator's receipt already said "starting"; the outcome lands on the helper's own row and here.
  const receipt = await stopWorkerAndHelpers(
    runtime,
    dispatchId,
    helperMutation(mutation, dispatchId)
  ).catch((error: unknown) => {
    console.warn('[orchestration] helper stop after its start failed', dispatchId, error)
  })
  const unconfirmed = receipt?.helpers?.filter((helper) => helper.outcome === 'unconfirmed') ?? []
  if (
    receipt &&
    ((receipt.state !== 'stopped' && !receipt.alreadySettled) ||
      receipt.helperStopError ||
      unconfirmed.length)
  ) {
    console.warn('[orchestration] helper stop after its start is unconfirmed', {
      dispatchId,
      state: receipt.state,
      lastError: receipt.lastError,
      helperStopError: receipt.helperStopError,
      unconfirmed: unconfirmed.map((helper) => ({
        dispatchId: helper.dispatchId,
        lastError: helper.lastError
      }))
    })
  }
}

const activeStopByRuntime = new WeakMap<
  OrcaRuntimeService,
  Map<string, { rules: string; receipt: Promise<WorkerStopReceipt> }>
>()

/** Coalesce same-runtime stops under the same rules so only one closes; under other rules, wait, then decide anew.
 *  beginWorkerStop admits this epoch only to recover a row stranded by a dead runtime. */
function dedupeWorkerStop(
  runtime: OrcaRuntimeService,
  dispatchId: string,
  options: WorkerStopOptions,
  stop: () => Promise<WorkerStopReceipt>
): Promise<WorkerStopReceipt> {
  let active = activeStopByRuntime.get(runtime)
  if (!active) {
    active = new Map()
    activeStopByRuntime.set(runtime, active)
  }
  const inFlight = active.get(dispatchId)
  const rules = `${options.retryUnproven === true}:${options.evenIfKept === true}`
  if (inFlight) {
    const again = () => dedupeWorkerStop(runtime, dispatchId, options, stop)
    return inFlight.rules === rules ? inFlight.receipt : inFlight.receipt.then(again, again)
  }
  const started = stop().finally(() => {
    if (active.get(dispatchId)?.receipt === started) {
      active.delete(dispatchId)
    }
  })
  active.set(dispatchId, { rules, receipt: started })
  return started
}
