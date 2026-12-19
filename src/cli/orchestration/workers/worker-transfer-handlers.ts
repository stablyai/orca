import type { CommandHandler } from '../../dispatch/dispatch'
import { printResult } from '../../output/command-result-output'
import {
  getOptionalPositiveIntegerFlag,
  getOptionalStringFlag,
  getRepeatedStringFlag,
  getRequiredStringFlag
} from '../../arguments/flags'
import type { WorkerTransfer } from '../../../shared/orchestration/transfer/worker-transfer-contract'

type Shown = WorkerTransfer & { reviewPath?: string | null; skipped?: string[] }
/** A worker on a paired server: its request went home, where the Run's coordinator runs it. */
type Queued = { queued: true; dispatch: string; messageId: string }

function where(t: WorkerTransfer): string {
  return t.toDispatchId ? `${t.toDispatchId} on ${t.toHost}` : t.toHost
}

export function transferLine(t: WorkerTransfer): string {
  const what =
    t.kind === 'commits'
      ? `${t.commitCount} commit${t.commitCount === 1 ? '' : 's'} at ${t.ref ?? '?'}`
      : `${t.files.length} file${t.files.length === 1 ? '' : 's'} in ${t.inbox ?? '?'}`
  return `${t.createdAt} ${t.fromDispatchId} on ${t.fromHost} -> ${where(t)}: ${what} (${t.bytes} bytes)`
}

function formatShown(t: Shown | Queued): string {
  if ('queued' in t) {
    return `Sent to the coordinator of ${t.dispatch}'s Run, which runs the transfer (request ${t.messageId}).`
  }
  const review = t.reviewPath ? `\nreview worktree: ${t.reviewPath}` : ''
  const skipped = t.skipped?.length ? `\nskipped: ${t.skipped.join(', ')}` : ''
  return `${transferLine(t)}${review}${skipped}`
}

function maxBytes(flags: Map<string, string | boolean>): number | undefined {
  return getOptionalPositiveIntegerFlag(flags, 'max-bytes')
}

export const ORCHESTRATION_TRANSFER_HANDLERS: Record<string, CommandHandler> = {
  'orchestration share': async ({ flags, client, json }) => {
    const response = await client.call<Shown | Queued>('orchestration.workerShare', {
      dispatch: getRequiredStringFlag(flags, 'dispatch'),
      to: getOptionalStringFlag(flags, 'to'),
      ...(flags.has('include-uncommitted') ? { includeUncommitted: true } : {}),
      ...(flags.has('review') ? { review: true } : {}),
      maxBytes: maxBytes(flags),
      from: getOptionalStringFlag(flags, 'from')
    })
    printResult(response, json, formatShown)
  },
  'orchestration send-files': async ({ flags, client, json }) => {
    const response = await client.call<Shown | Queued>('orchestration.workerSendFiles', {
      to: getRequiredStringFlag(flags, 'to'),
      dispatch: getOptionalStringFlag(flags, 'dispatch'),
      paths: getRepeatedStringFlag(flags, 'path'),
      maxBytes: maxBytes(flags),
      from: getOptionalStringFlag(flags, 'from')
    })
    printResult(response, json, formatShown)
  },
  'orchestration transfers': async ({ flags, client, json }) => {
    const response = await client.call<{ transfers: WorkerTransfer[] }>(
      'orchestration.workerTransferList',
      {
        dispatch: getRequiredStringFlag(flags, 'dispatch'),
        limit: getOptionalPositiveIntegerFlag(flags, 'limit')
      }
    )
    printResult(response, json, (result) =>
      result.transfers.length === 0
        ? 'No transfers.'
        : result.transfers.map(transferLine).join('\n')
    )
  }
}
