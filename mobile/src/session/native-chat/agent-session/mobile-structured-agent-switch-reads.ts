import type { AgentJournalSubmission } from '../../../../../src/shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionQueuedMessage } from '../../../../../src/shared/agent-session/requests/agent-session-queued-message-wire'

/** A chat's queue and journal as one read showed them. */
export type MobileStructuredSwitchRead = {
  queued: readonly Pick<AgentSessionQueuedMessage, 'messageId' | 'batchBlock'>[]
  submissions: readonly Pick<
    AgentJournalSubmission,
    'clientMessageId' | 'queuedMessageId' | 'dispatchState' | 'submittedSequence'
  >[]
}

/** What one read proves about this phone's sent messages: `deleted` cards left the queue untaken;
 *  `accepted` sends reached their agent, so the switch they carried has been made; `rejected` ones
 *  failed, so it never will be; `overtaken` accepted sends have a later accepted send behind them,
 *  so whatever switch they made was reported long ago. Only a first read (the chat just opened)
 *  says so: while watched, the status feed reports the switch, and a lagging one must not lose it. */
export type MobileStructuredSwitchReadChange = {
  deleted: ReadonlySet<string>
  accepted: ReadonlySet<string>
  rejected: ReadonlySet<string>
  overtaken: ReadonlySet<string>
  /** On a first read, every id the loaded journal names: an accepted send missing from it was
   *  followed by enough sends to scroll it out, so it is overtaken too. */
  listed: ReadonlySet<string> | null
}

const NOTHING: ReadonlySet<string> = new Set()

export function mobileStructuredSwitchReadChange(
  prev: MobileStructuredSwitchRead | null,
  next: MobileStructuredSwitchRead
): MobileStructuredSwitchReadChange {
  const queued = new Set(next.queued.map((card) => card.messageId))
  const accepted = new Set<string>()
  const rejected = new Set<string>()
  const overtaken = new Set<string>()
  // A returned card is still queued and can go again; a cut queue may hide it.
  if (next.queued[0]?.batchBlock !== 'incomplete') {
    // Hosts that predate submittedSequence send rows in journal order.
    const order = next.submissions.map((submission, index) => submission.submittedSequence ?? index)
    const newest = Math.max(
      -1,
      ...order.filter((_, index) => next.submissions[index]?.dispatchState === 'accepted')
    )
    next.submissions.forEach((submission, index) => {
      const into =
        submission.dispatchState === 'accepted'
          ? accepted
          : submission.dispatchState === 'rejected'
            ? rejected
            : null
      for (const id of [submission.clientMessageId, submission.queuedMessageId]) {
        if (into && id !== undefined && !queued.has(id)) {
          into.add(id)
          if (!prev && into === accepted && (order[index] ?? newest) < newest) {
            overtaken.add(id)
          }
        }
      }
    })
  }
  const listed = prev
    ? null
    : new Set(
        next.submissions.flatMap(({ clientMessageId, queuedMessageId }) =>
          queuedMessageId === undefined ? [clientMessageId] : [clientMessageId, queuedMessageId]
        )
      )
  return { deleted: deletedCards(prev, next, queued), accepted, rejected, overtaken, listed }
}

/** Cards in `prev`'s queue missing from `next`'s without a hand-off. Only two reads of one live
 *  stream can tell: a replaced page may leave the hand-off out, a cut queue hides cards still
 *  waiting, and a batch or split moves cards under ids that name none of them. */
function deletedCards(
  prev: MobileStructuredSwitchRead | null,
  next: MobileStructuredSwitchRead,
  queued: ReadonlySet<string>
): ReadonlySet<string> {
  if (!prev || next.queued[0]?.batchBlock === 'incomplete') {
    return NOTHING
  }
  const prevQueued = new Set(prev.queued.map((card) => card.messageId))
  if ([...queued].some((id) => id.includes(':split:') && !prevQueued.has(id))) {
    return NOTHING
  }
  const known = new Set(prev.submissions.map((submission) => submission.clientMessageId))
  const nextIds = new Set(next.submissions.map((submission) => submission.clientMessageId))
  if ([...known].some((id) => !nextIds.has(id))) {
    return NOTHING
  }
  const handedOff = new Set<string>()
  for (const { clientMessageId, queuedMessageId } of next.submissions) {
    if (queuedMessageId === undefined) {
      continue
    }
    if (queuedMessageId.startsWith('queue-batch:') && !known.has(clientMessageId)) {
      return NOTHING
    }
    handedOff.add(queuedMessageId)
  }
  return new Set([...prevQueued].filter((id) => !queued.has(id) && !handedOff.has(id)))
}
