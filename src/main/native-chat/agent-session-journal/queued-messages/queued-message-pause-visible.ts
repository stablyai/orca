import {
  queuedBefore,
  queuePauseHolding,
  type DerivedQueuePause,
  type QueueCard
} from './queued-message-pause'

/** Resume applies when any waiting row is held by a queue pause. */
function resumableQueuePause(
  pauses: readonly DerivedQueuePause[],
  cards: readonly QueueCard[]
): DerivedQueuePause | null {
  for (const card of cards) {
    const holding = queuePauseHolding(pauses, card)
    if (holding) {
      return holding
    }
  }
  return null
}

/** A clear hides the queue-wide pause banner. A newer reopen outranks Stop and failure, and shows
 *  for held personal messages or automation runs. Held mail alone waits silently. */
export function visibleResumableQueuePause(
  pauses: readonly DerivedQueuePause[],
  cards: readonly QueueCard[]
): DerivedQueuePause | null {
  if (pauses.some((pause) => pause.reason === 'cleared')) {
    return null
  }
  const visible = Math.max(
    0,
    ...pauses
      .filter((pause) => pause.reason === 'stopped' || pause.reason === 'failed')
      .map((pause) => pause.since?.sequence ?? 0)
  )
  const reopened = pauses.filter(
    (pause) =>
      pause.reason === 'restarted' && (!visible || !pause.since || visible < pause.since.sequence)
  )
  const candidates = reopened.length > 0 ? reopened : [resumableQueuePause(pauses, cards)]
  return (
    candidates.find(
      (pause) =>
        pause?.reason !== 'restarted' ||
        cards.some((card) => queuePauseHoldsVisibleCard(pause, card))
    ) ?? null
  )
}

function queuePauseHoldsVisibleCard(pause: DerivedQueuePause, card: QueueCard): boolean {
  return (
    card.state === 'waiting' &&
    card.holdReason === null &&
    (card.unattended !== true || card.body?.origin === 'automation-run') &&
    card.body?.from === undefined &&
    queuedBefore(pause, card)
  )
}
