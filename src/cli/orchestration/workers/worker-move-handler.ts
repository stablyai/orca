import type { CommandHandler } from '../../dispatch/dispatch'
import { printResult } from '../../output/command-result-output'
import { getOptionalStringFlag, getRequiredStringFlag } from '../../arguments/flags'
import { resolveCoordinatorTerminalHandle } from '../identity/terminal-identity'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

// A move seals the worker, copies its last turn and restores it on the target before it answers.
const WORKER_MOVE_TIMEOUT_MS = 15 * 60 * 1000

type WorkerMoveReceipt =
  | {
      moved: true
      from: string
      dispatchId: string
      to: string
      generation: number
      // Absent from an older Orca.
      leftBehind?: string[]
      uncarried?: string[]
      source?: string
    }
  | { queued: true; dispatchId: string; toName: string; replaced: boolean; message: string }

function receiptText(value: WorkerMoveReceipt): string {
  if ('queued' in value) {
    return value.replaced ? `${value.message} It replaces the move queued before.` : value.message
  }
  const lines = [
    `Moved Dispatch ${value.from} to ${value.to}: it continues as Dispatch ${value.dispatchId}.`
  ]
  const where = value.source ? ` on ${value.source}` : ''
  if (value.leftBehind?.length) {
    lines.push(
      `Left behind${where} (untracked secret-looking files and files over 20 MiB are never carried): ${value.leftBehind.join(', ')}`
    )
  }
  if (value.uncarried?.length) {
    lines.push(`Not carried: ${value.uncarried.join('; ')}`)
  }
  return lines.join('\n')
}

export const ORCHESTRATION_WORKER_MOVE_HANDLER: Record<string, CommandHandler> = {
  'orchestration worker-move': async ({ flags, client, json }) => {
    const dispatch = getRequiredStringFlag(flags, 'dispatch')
    if (flags.has('cancel')) {
      const cancelled = await client.call<RpcResultByMethod['orchestration.workerMoveCancel']>(
        'orchestration.workerMoveCancel',
        { dispatch, from: await resolveCoordinatorTerminalHandle(flags, client) }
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
        from: await resolveCoordinatorTerminalHandle(flags, client),
        repo: getOptionalStringFlag(flags, 'repo'),
        ...(flags.has('force') ? { force: true } : {}),
        ...(flags.has('lost') ? { lost: true } : {})
      },
      { timeoutMs: WORKER_MOVE_TIMEOUT_MS }
    )
    printResult(result, json, receiptText)
  }
}
