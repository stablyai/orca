import type { JournalSubmissionConsume } from '../journal-store-contracts'
import { QueuedMessageNotConsumableError } from './queued-message-consume-error'
import type { QueuedMessageRow } from './queued-message-table'

/** Manual Send validates the exact named card before its handoff. */
export function assertQueuedCardConsumable(
  input: JournalSubmissionConsume & { consumedAs: string; fingerprint: string },
  card: QueuedMessageRow | null
): void {
  if (
    card !== null &&
    card.state === input.expect &&
    card.fingerprint === input.fingerprint &&
    input.consumedAs !== input.messageId
  ) {
    return
  }
  throw new QueuedMessageNotConsumableError(input.messageId, input.expect)
}
