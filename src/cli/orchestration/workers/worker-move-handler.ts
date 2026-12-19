import type { CommandHandler } from '../../dispatch/dispatch'
import { printResult } from '../../output/command-result-output'
import { getOptionalStringFlag, getRequiredStringFlag } from '../../arguments/flags'
import { resolveCoordinatorTerminalHandle } from '../identity/terminal-identity'

// A move seals the worker, copies its last turn and restores it on the target before it answers.
const WORKER_MOVE_TIMEOUT_MS = 15 * 60 * 1000

type WorkerMoveReceipt =
  | { moved: true; from: string; dispatchId: string; to: string; generation: number }
  | { queued: true; dispatchId: string; toName: string; replaced: boolean; message: string }

type WorkerMoveCancelReceipt = { cancelled: true; dispatchId: string; to: string }

function receiptText(value: WorkerMoveReceipt): string {
  if ('queued' in value) {
    return value.replaced ? `${value.message} It replaces the move queued before.` : value.message
  }
  return `Moved Dispatch ${value.from} to ${value.to}: it continues as Dispatch ${value.dispatchId}.`
}

export const ORCHESTRATION_WORKER_MOVE_HANDLER: Record<string, CommandHandler> = {
  'orchestration worker-move': async ({ flags, client, json, cwd }) => {
    const dispatch = getRequiredStringFlag(flags, 'dispatch')
    if (flags.has('cancel')) {
      const cancelled = await client.call<WorkerMoveCancelReceipt>(
        'orchestration.workerMoveCancel',
        { dispatch, from: await resolveCoordinatorTerminalHandle(flags, cwd, client) }
      )
      printResult(
        cancelled,
        json,
        (value) => `Cancelled the move of Dispatch ${value.dispatchId} to ${value.to}.`
      )
      return
    }
    const result = await client.call<WorkerMoveReceipt>(
      'orchestration.workerMove',
      {
        dispatch,
        to: getRequiredStringFlag(flags, 'to'),
        from: await resolveCoordinatorTerminalHandle(flags, cwd, client),
        repo: getOptionalStringFlag(flags, 'repo'),
        ...(flags.has('force') ? { force: true } : {}),
        ...(flags.has('lost') ? { lost: true } : {})
      },
      { timeoutMs: WORKER_MOVE_TIMEOUT_MS }
    )
    printResult(result, json, receiptText)
  }
}
