import type { OwnerMessageStore } from './owner-message-store'

const DAY = 24 * 60 * 60_000

export type OwnerMessageRetention = {
  /** Null keeps them. */
  days: () => number | null
  deleted: () => void
}

/** Once a day, and on the next maintenance pass after the setting changes. Never throws. */
export function createOwnerMessageRetentionPrune(
  retention: OwnerMessageRetention | undefined
): (messages: OwnerMessageStore) => void {
  let prunedAt = Number.NEGATIVE_INFINITY
  let prunedDays: number | null | undefined
  return (messages) => {
    if (!retention) {
      return
    }
    try {
      const days = retention.days()
      if (days === prunedDays && Date.now() - prunedAt < DAY) {
        return
      }
      prunedAt = Date.now()
      prunedDays = days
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
