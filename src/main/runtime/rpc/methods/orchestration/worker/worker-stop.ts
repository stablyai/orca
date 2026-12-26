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
import { errorMessage } from '../../../../../../shared/errors/error-message'
import { stopSingleWorker, type StopMutation } from './stop/single-worker-stop'
import { settleRestartCutStart } from '../../../../orchestration/workers/turn-stops/awaiting-worker-start-report'
import { closeStoppedWorkerTerminals } from './release/worker-bound-terminal-close'
import { completeWorkerTerminalRelease } from './release/worker-release-completion'
import { keptOpenStopRefusal } from '../../../../orchestration/db/worker-terminal/worker-terminal-user-keep'
import { isStructuredWorkerHandle } from '#shared/orchestration/workers/structured-worker-handle'
import { parseOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import type { WorkerDispatchRow } from '../../../../orchestration/db/orchestration-records'
import { parseRecordedWorkerLaunchOptions } from './start/launch/recorded-worker-launch-options'

export const ORCHESTRATION_WORKER_STOP_METHODS = [
  defineOrchestrationMethod({
    name: 'orchestration.workerStop',
    access: { kind: 'writes', targets: { dispatch: 'dispatch' } },
    permission: 'workspace',
    share: 'not-shared',
    params: WorkerDispatchParams,
    handler: async ({ dispatch }, { runtime, orchestrationMutation, orchestrationCaller }) => {
      const db = runtime.getOrchestrationDb()
      // A peer may be retrying a stop issued before abandon handed the terminal back.
      const worker =
        orchestrationCaller?.kind === 'peer'
          ? undefined
          : db.workerDispatches.getWorkerDispatch(dispatch)
      if (worker && abandonedStopTarget(db, worker) === 'terminal') {
        const receipt = await stopAbandonedTerminal(runtime, db, dispatch)
        return withStoppedHelpers(runtime, dispatch, orchestrationMutation, receipt)
      }
      return stopWorkerAndHelpers(runtime, dispatch, orchestrationMutation)
    }
  })
]

/** A terminal close cannot prove a chat or a Hermes turn has ended. */
export function abandonedStopTarget(
  db: OrchestrationDb,
  worker: WorkerDispatchRow
): 'chat' | 'hermes' | 'terminal' | undefined {
  const handle = worker.agent_terminal_handle
  if (worker.state !== 'abandoned' || !handle) {
    return undefined
  }
  if (isStructuredWorkerHandle(handle) || parseOrcaSessionAddress(handle)) {
    return 'chat'
  }
  if (parseRecordedWorkerLaunchOptions(worker.start_options).agent === 'hermes') {
    return 'hermes'
  }
  return worker.stage === 'abandoned' &&
    !db.federatedDispatches.getFederatedDispatch(worker.dispatch_id)
    ? 'terminal'
    : undefined
}

async function stopAbandonedTerminal(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  dispatchId: string
): Promise<WorkerStopReceipt> {
  const receipt = { dispatchId, state: 'abandoned', alreadySettled: true, processAction: 'none' }
  const request = db.terminalReleases.requestWorkerTerminalRelease(dispatchId, {
    stopAbandoned: true
  })
  if (request.disposition !== 'requested') {
    if (request.disposition === 'retained' && request.reason === 'user_kept') {
      throw keptOpenStopRefusal(dispatchId)
    }
    return request.disposition === 'retained' ? { ...receipt, reason: request.reason } : receipt
  }
  const result = await completeWorkerTerminalRelease({
    runtime,
    db,
    dispatchId,
    resource: request.resource,
    keepBound: true
  })
  const { processAction } = result
  if (result.state === 'released' || result.state === 'already_released') {
    return { ...receipt, processAction }
  }
  return {
    ...receipt,
    state: 'stop_unknown',
    processAction,
    lastError:
      result.lastError ??
      `Could not confirm the stop of ${dispatchId}. Check worker-show before retrying worker-stop.`
  }
}

/** Stopping a worker stops every helper under it; a kept-open helper is reported, not refused. */
export function stopWorkerAndHelpers(
  runtime: OrcaRuntimeService,
  dispatchId: string,
  mutation: StopMutation
): Promise<WorkerStopReceipt> {
  return dedupeWorkerStop(runtime, dispatchId, async () => {
    const stopped = await stopSingleWorker(runtime, dispatchId, mutation)
    const db = runtime.getOrchestrationDb()
    // An unproven stop whose process is gone ends its worker as abandoned.
    const ended =
      stopped.state === 'stopped' ||
      db.workerDispatches.getWorkerDispatch(dispatchId)?.state === 'abandoned'
    if (ended && !stopped.alreadySettled) {
      await closeStoppedWorkerTerminals(runtime, db, dispatchId)
    }
    return withStoppedHelpers(runtime, dispatchId, mutation, stopped)
  })
}

/** Runs after the creator's fence commits, so a helper started later was refused, or is stopped when its start finishes. */
export async function withStoppedHelpers(
  runtime: OrcaRuntimeService,
  creatorDispatchId: string,
  mutation: StopMutation,
  receipt: WorkerStopReceipt
): Promise<WorkerStopReceipt> {
  const helpers = [
    ...(receipt.helpers ?? []),
    ...(await stopHelpers(runtime, creatorDispatchId, mutation))
  ]
  return helpers.length ? { ...receipt, helpers } : receipt
}

async function stopHelpers(
  runtime: OrcaRuntimeService,
  creatorDispatchId: string,
  mutation: StopMutation
): Promise<HelperStopOutcome[]> {
  const db = runtime.getOrchestrationDb()
  const outcomes = await mapWithConcurrency(
    db.workerStops.listHelperDispatchIds(creatorDispatchId),
    8,
    async (dispatchId): Promise<HelperStopOutcome[]> => {
      const helper = { dispatchId, creatorDispatchId }
      // A runtime that restarted mid-start never finishes it; settle it as worker-show does, then stop it.
      const worker = settleRestartCutStart(db, dispatchId, runtime)
      const state = worker?.state
      // One still waiting on its agent has typed nothing, and no start receipt will stop it later.
      if (state === 'starting' && !isWorkerAwaitingAgent(worker)) {
        return [
          { ...helper, outcome: 'starting', state },
          ...(await stopHelpers(runtime, dispatchId, mutation))
        ]
      }
      try {
        const receipt = await stopWorkerAndHelpers(
          runtime,
          dispatchId,
          helperMutation(mutation, dispatchId)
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
          ...(await stopHelpers(runtime, dispatchId, mutation))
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
  const db = runtime.getOrchestrationDb()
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
  Map<string, Promise<WorkerStopReceipt>>
>()

/** Coalesce same-runtime stops so only one closes; beginWorkerStop admits this epoch only to recover a row stranded by a dead runtime. */
function dedupeWorkerStop(
  runtime: OrcaRuntimeService,
  dispatchId: string,
  stop: () => Promise<WorkerStopReceipt>
): Promise<WorkerStopReceipt> {
  let active = activeStopByRuntime.get(runtime)
  if (!active) {
    active = new Map()
    activeStopByRuntime.set(runtime, active)
  }
  const inFlight = active.get(dispatchId)
  if (inFlight) {
    return inFlight
  }
  const started = stop().finally(() => {
    if (active.get(dispatchId) === started) {
      active.delete(dispatchId)
    }
  })
  active.set(dispatchId, started)
  return started
}
