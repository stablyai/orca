import type Database from '../../sqlite/sync-database'
import type { AgentJournalSubmission } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { ResolveDispatchInput } from './journal-store-contracts'
import type { JournalAppliedRejection } from './journal-writer-changes'
import type { JournalDomainQueueRow } from './journal-domain-queue-rows'
import {
  readJournalDomainSubmissionAttempt,
  type JournalDomainSubmissionTarget
} from './journal-domain-submission-records'
import { queuedHandOffOutcome } from './projection/journal-dispatch-settlement'

/** Proof that this rejection ended the send a child was started for, read from the attempt the
 *  writer is applying (before presentation normalization), never from a caller's copy. */
export function journalDomainAppliedRejection(
  db: Database.Database,
  target: JournalDomainSubmissionTarget,
  input: ResolveDispatchInput,
  next: AgentJournalSubmission,
  linkedCard: JournalDomainQueueRow | null
): JournalAppliedRejection | undefined {
  if (input.state !== 'rejected') {
    return undefined
  }
  const { clientMessageId } = input
  if (next.queuedMessageId === undefined) {
    // A direct send has no card to retry under a new id: only its own id ends it.
    return input.openingSend === undefined || input.openingSend === clientMessageId
      ? { clientMessageId, opening: clientMessageId }
      : undefined
  }
  const handOff = queuedHandOffOutcome(next)
  // A card waiting again is the same pending send.
  if (!linkedCard || handOff === 'waiting') {
    return undefined
  }
  const card = { messageId: linkedCard.card.messageId, handOff }
  const opening = input.openingSend ?? clientMessageId
  if (opening === clientMessageId) {
    return { clientMessageId, card, opening }
  }
  // A later attempt of the card the child's opening attempt left waiting ends that send.
  const original = readJournalDomainSubmissionAttempt(db, target, opening, false)?.submission
  return original?.dispatchState === 'rejected' &&
    original.queuedMessageId === card.messageId &&
    queuedHandOffOutcome(original) === 'waiting'
    ? { clientMessageId, card, opening }
    : undefined
}
