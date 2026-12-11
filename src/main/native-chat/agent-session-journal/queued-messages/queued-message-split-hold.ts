import { queuePauseHolding, type DerivedQueuePause } from './queued-message-pause'

type SplitCard = Parameters<typeof queuePauseHolding>[1]

/**
 * How a split Send-all holds its later parts for the person. Null when a hold the person lifts
 * already covers each part. With no `since`, from the split itself, since a part is not held. A
 * restart's hold may be released, so a part only it covers is held from that hold's own boundary,
 * which leaves the restart boundary where it is. `pauses` are derived with membership, as
 * `deriveQueuePauses` gives them, so a card whose restart hold a later acceptance lifted is not held.
 */
export function queueSplitHold(
  pauses: readonly DerivedQueuePause[],
  laterFirstCards: readonly SplitCard[]
): { since?: number } | null {
  const holding = laterFirstCards.map((card) =>
    queuePauseHolding(pauses, { ...card, state: 'waiting', holdReason: null })
  )
  if (holding.includes(undefined)) {
    return {}
  }
  const restarted = holding.find((pause) => pause?.reason === 'restarted')?.since
  return restarted ? { since: restarted.sequence } : null
}
