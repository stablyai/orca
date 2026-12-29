import type { WorkerDispatchRow } from '../orchestration-records'

/** A start whose agent wasn't ready at its caller's budget: Orca watches on in this runtime, with no
 *  brief typed, so a stop may end it and a restart fails it. */
export const WORKER_AWAITING_AGENT_STAGE = 'awaiting_agent'

/** Such a start has typed nothing yet, so it stops as a running worker does. */
export function isWorkerAwaitingAgent(
  worker: { state: string; stage: string } | undefined
): boolean {
  return worker?.state === 'starting' && worker.stage === WORKER_AWAITING_AGENT_STAGE
}

/** A worker a stop can begin on: running, of unknown start, or still waiting on its agent. */
export function isWorkerStoppable(worker: { state: string; stage: string }): boolean {
  return (
    worker.state === 'ready' || worker.state === 'start_unknown' || isWorkerAwaitingAgent(worker)
  )
}

/** A `stopping` row whose stop belongs to a runtime that can no longer report its outcome. */
export function isStopStrandedByAnotherRuntime(
  worker: WorkerDispatchRow,
  runtimeEpoch: string
): boolean {
  return worker.state === 'stopping' && worker.runtime_epoch !== runtimeEpoch
}

/** Whether a worker may still be handed its brief: no stop has begun and its Dispatch isn't settled. */
export function mayWorkerTakeBrief(worker: { state: string; stage: string } | undefined): boolean {
  return worker !== undefined && (worker.state === 'starting' || isWorkerStoppable(worker))
}

/** A structured worker whose agent was still starting at its caller's budget. The host holds its brief
 *  and hands it over when the agent attaches; durably start_unknown, so that turn makes it ready. */
export const WORKER_AGENT_STARTING_STAGE = 'agent_starting'
