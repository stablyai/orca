import type { JournalQueueReadCard } from '../../agent-session-journal/journal-domain-queue-reads'
import type { SqlAgentSessionJournal } from '../../agent-session-journal/journal-sql-store'
import { isWriterConflictCard } from '../../agent-session-journal/queued-messages/journal-writer-intent'
import {
  QUEUED_MESSAGE_PAUSED_SEND_FAILED,
  type AgentSessionQueuedMessage
} from '../../../../shared/agent-session/requests/agent-session-queued-message-wire'
import { journalDomainAdmittedPersonal } from '../../agent-session-journal/queued-messages/queued-message-table'
import { queueBatchRevision } from '../../agent-session-journal/queued-messages/queue-batch-revision'
import {
  queuePauseHolding,
  type DerivedQueuePause
} from '../../agent-session-journal/queued-messages/queued-message-pause'

/** Conversion holds are separate from queue pauses, which may cover only older cards. */
export function publishedQueueCardList(
  journal: Pick<SqlAgentSessionJournal, 'physicalCursor'>,
  rows: readonly JournalQueueReadCard[],
  pauses: readonly DerivedQueuePause[],
  publishTargetAgent: boolean
) {
  const published: AgentSessionQueuedMessage[] = []
  const missing: number[] = []
  let hasWriterRetry = false
  for (const row of rows) {
    if (row.state !== 'waiting' && row.state !== 'returned') {
      continue
    }
    const held = row.state === 'waiting' && row.holdReason !== null
    const steers =
      row.state === 'waiting' &&
      !held &&
      row.deliveryMode === 'steer' &&
      row.unattended === false &&
      row.body.command === undefined
    const { itemOwner, ...wireBody } = row.body
    const returnedRejection = row.state === 'returned' ? row.returnedRejection : null
    const retryRevision =
      row.retryRevision && isWriterConflictCard(row) ? row.retryRevision : undefined
    const unbound = row.missingWriterTarget === 'unknown'
    hasWriterRetry ||= retryRevision !== undefined || unbound
    if (row.missingWriterTarget === 'ordinary') {
      missing.push(published.length)
    }
    published.push({
      messageId: row.messageId,
      position: row.position,
      body: itemOwner === undefined ? row.body : wireBody,
      state: row.state,
      queuePaused: queuePauseHolding(pauses, row) !== undefined,
      ...(!journalDomainAdmittedPersonal(row) ? { unattended: true as const } : {}),
      ...(itemOwner ? { itemOwner } : {}),
      ...(held ? { paused: true as const } : {}),
      // Unknown stored reasons remain plain holds.
      ...(held && row.holdReason === QUEUED_MESSAGE_PAUSED_SEND_FAILED
        ? { pausedReason: row.holdReason }
        : {}),
      ...(row.state === 'returned' ? { returnedReason: row.returnedReason } : {}),
      ...(returnedRejection ? { returnedRejection } : {}),
      ...(retryRevision ? { retryRevision } : {}),
      ...(unbound ? { writerRetryBlocked: 'missingDestination' as const } : {}),
      ...(steers ? { steers: true as const } : {}),
      ...(publishTargetAgent && row.targetSelection
        ? { targetAgent: row.targetSelection.agent }
        : {})
    })
  }
  if (published.length >= 2) {
    published[0]!.batchRevision = queueBatchRevision(journal.physicalCursor().epoch, rows, pauses)
  }
  // The same journal can be read before and after a change in Bot ownership.
  let localWriterList = hasWriterRetry ? published : undefined
  if (missing.length) {
    localWriterList = published.slice()
    for (const index of missing) {
      localWriterList[index] = { ...published[index]!, writerRetryBlocked: 'missingDestination' }
    }
  }
  const list: AgentSessionQueuedMessage[] = hasWriterRetry
    ? published.map((card) => {
        if (!card.retryRevision) {
          return card
        }
        const { retryRevision: _revision, ...rest } = card
        return { ...rest, writerRetryBlocked: 'destinationUnavailable' }
      })
    : published
  return { list, localWriterList, hasWriterRetry }
}
