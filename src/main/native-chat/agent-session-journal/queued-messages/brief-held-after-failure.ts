import type { DerivedQueuePause, QueueCard } from './queued-message-pause'
import { queuedBefore } from './queued-message-pause'

/** A coordinator's follow-up brief queued on a chat whose last turn failed: the queue-pause rules
 *  hold it there (queuedBefore: mail stays unless mailRuns releases it, a group room that goes on
 *  releases its own, task briefs keep waiting, #76300), while the admission receipt already
 *  reported the send accepted. Reading the hold is the receipt's job, so the coordinator is never
 *  told a turn is running when none is. */
export function briefHeldByFailedTurn(
  pauses: readonly DerivedQueuePause[],
  cards: readonly QueueCard[]
): boolean {
  return pauses.some(
    (pause) =>
      pause.reason === 'failed' &&
      cards.some(
        (card) => card.state === 'waiting' && card.holdReason === null && queuedBefore(pause, card)
      )
  )
}
