import { createHash } from 'node:crypto'
import type { JournalQueueReadCard } from '../journal-domain-queue-reads'
import type { DerivedQueuePause } from './queued-message-pause'

/** Edit lease renewals leave the ordered rows and pause marks untouched. */
export function queueBatchRevision(
  epoch: string,
  rows: readonly JournalQueueReadCard[],
  pauses: readonly DerivedQueuePause[]
): string {
  const members = rows
    .filter((row) => row.state === 'waiting' || row.state === 'returned')
    .map(({ messageId, position, rowRevision, holdReason }) => [
      messageId,
      position,
      rowRevision,
      holdReason
    ])
  return createHash('sha256')
    .update(JSON.stringify([epoch, members, pauses]))
    .digest('hex')
}
