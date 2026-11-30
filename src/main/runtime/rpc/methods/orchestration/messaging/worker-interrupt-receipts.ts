import type { WorkerInterruptReceipt } from '../../../../../../shared/orchestration/workers/worker-interrupt-send'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'

export const IDLE: WorkerInterruptReceipt = {
  state: 'idle',
  message: 'Orca found no active turn to interrupt. The message was sent normally.'
}
export const INTERRUPTED: WorkerInterruptReceipt = {
  state: 'interrupted',
  message:
    'Ended the current turn. The worker and its edits are kept, and the message is queued for its next turn.'
}

export class WorkerInterruptRefusal extends OrchestrationError {
  constructor(readonly reason: string) {
    super(
      'invalid_argument',
      `${reason} Use orca orchestration send --to dispatch:<id> without --interrupt to queue a message, or orca orchestration worker-show --dispatch <id> to check the worker.`
    )
  }
}

export function refuseWorkerInterrupt(reason: string): OrchestrationError {
  return new WorkerInterruptRefusal(reason)
}

export function unconfirmedWorkerInterrupt(
  dispatchId: string,
  detail: string
): WorkerInterruptReceipt {
  return {
    state: 'unconfirmed',
    message: `The message was saved. ${detail} Check the worker with orca orchestration worker-show --dispatch ${dispatchId}.`
  }
}

export type InterruptTurn = (
  signal: AbortSignal,
  remainingMs: () => number
) => Promise<WorkerInterruptReceipt>
