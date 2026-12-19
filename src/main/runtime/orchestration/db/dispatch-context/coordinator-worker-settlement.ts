import type { OrchestrationCoordinatorKey } from '../../addressing/orchestration-caller-identity'
import { runBoundToCoordinator } from '../../addressing/orchestration-caller-identity'
import { OrchestrationError } from '../../orchestration-error'
import { runLifecycleWriteTransaction } from '../lifecycle-write-transaction-runner'
import type { OrchestrationDb } from '../orchestration-db'
import type { WorkerReportOutcome } from '../orchestration-records'

export type SupervisorWorkerSettlementResult = {
  dispatchId: string
  taskId: string
  outcome: WorkerReportOutcome
  alreadySettled: boolean
}

export function settleWorkerDispatchAsSupervisor(
  this: OrchestrationDb,
  params: {
    dispatchId: string
    outcome: WorkerReportOutcome
    result: string
    supervisor: OrchestrationCoordinatorKey
  }
): SupervisorWorkerSettlementResult {
  return runLifecycleWriteTransaction(this.db, 'settle_worker_as_supervisor', () => {
    const dispatch = this.getDispatchContextById(params.dispatchId)
    if (!dispatch) {
      throw new OrchestrationError(
        'dispatch_not_found',
        `Dispatch ${params.dispatchId} was not found.`
      )
    }
    const run = this.getRun(dispatch.run_id)
    if (!run || !runBoundToCoordinator(run, params.supervisor)) {
      throw new OrchestrationError(
        'consumer_fenced',
        `This caller does not supervise Run ${dispatch.run_id}, which owns Dispatch ${params.dispatchId}. Nothing changed.`,
        { effectsApplied: false, dispatchId: params.dispatchId }
      )
    }
    const worker = this.getWorkerDispatch(params.dispatchId)
    if (!worker) {
      throw new OrchestrationError(
        'dispatch_inactive',
        `Dispatch ${params.dispatchId} has no supervised worker to settle.`,
        { effectsApplied: false, dispatchId: params.dispatchId }
      )
    }
    const task = this.getTask(dispatch.task_id)
    if (!task) {
      throw new OrchestrationError(
        'dispatch_not_found',
        `Task ${dispatch.task_id} for Dispatch ${params.dispatchId} was not found.`
      )
    }
    const expectedDispatchStatus = params.outcome === 'succeeded' ? 'completed' : 'failed'
    const expectedTaskStatus = params.outcome === 'succeeded' ? 'completed' : 'failed'
    if (
      dispatch.status === expectedDispatchStatus &&
      task.status === expectedTaskStatus &&
      worker.state === params.outcome
    ) {
      return {
        dispatchId: dispatch.id,
        taskId: dispatch.task_id,
        outcome: params.outcome,
        alreadySettled: true
      }
    }
    if (dispatch.status !== 'pending' && dispatch.status !== 'dispatched') {
      throw new OrchestrationError(
        'dispatch_inactive',
        `Dispatch ${params.dispatchId} is already ${dispatch.status}; it cannot be settled as ${params.outcome}.`,
        { effectsApplied: false, dispatchId: params.dispatchId, taskId: dispatch.task_id }
      )
    }
    if (worker.state === 'stopping') {
      throw new OrchestrationError(
        'dispatch_inactive',
        `Dispatch ${params.dispatchId} is stopping; wait for worker-stop to settle before settling it.`,
        { effectsApplied: false, dispatchId: params.dispatchId }
      )
    }
    if (!['ready', 'start_unknown', 'stop_unknown'].includes(worker.state)) {
      throw new OrchestrationError(
        'dispatch_inactive',
        `Dispatch ${params.dispatchId} has not been handed over yet (worker is ${worker.state}).`,
        { effectsApplied: false, dispatchId: params.dispatchId }
      )
    }
    const settlement = this.settleWorkerReportInTransaction({
      taskId: dispatch.task_id,
      dispatchId: dispatch.id,
      outcome: params.outcome,
      result: params.result
    })
    if (settlement.action === 'rejected') {
      throw new OrchestrationError('dispatch_inactive', settlement.reason, {
        effectsApplied: false,
        dispatchId: dispatch.id,
        taskId: dispatch.task_id
      })
    }
    return {
      dispatchId: dispatch.id,
      taskId: dispatch.task_id,
      outcome: params.outcome,
      alreadySettled: settlement.duplicate
    }
  })
}

export type SupervisorWorkerSettlementMethods = {
  settleWorkerDispatchAsSupervisor: typeof settleWorkerDispatchAsSupervisor
}

export function attachSupervisorWorkerSettlement(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    settleWorkerDispatchAsSupervisor
  })
}
