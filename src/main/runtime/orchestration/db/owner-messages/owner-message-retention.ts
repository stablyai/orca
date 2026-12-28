import type { OwnerMessageStore } from './owner-message-store'

const DAY = 24 * 60 * 60_000

/** How long the owner keeps archived messages, and who hears that some were deleted. */
export type OwnerMessageRetention = {
  /** Null keeps them. */
  days: () => number | null
  deleted: () => void
}

/** One pass per start, then one a day. Never throws: the rest of maintenance must still run. */
export function createOwnerMessageRetentionPrune(
  retention: OwnerMessageRetention | undefined
): (messages: OwnerMessageStore) => void {
  let prunedAt = Number.NEGATIVE_INFINITY
  return (messages) => {
    if (!retention || Date.now() - prunedAt < DAY) {
      return
    }
    prunedAt = Date.now()
    try {
      const days = retention.days()
      if (
        days !== null &&
        messages.deleteArchived({ closedBefore: Date.now() - days * DAY }).deleted > 0
      ) {
        retention.deleted()
      }
    } catch (error) {
      console.warn('[orchestration] agent message retention failed', error)
    }
  }
}
