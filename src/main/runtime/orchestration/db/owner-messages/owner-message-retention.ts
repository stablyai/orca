import type { OwnerMessageStore } from './owner-message-store'

const DAY = 24 * 60 * 60_000

export type OwnerMessageRetention = {
  days: () => number | null
  deleted: () => void
}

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
      const deleted =
        days === null
          ? 0
          : messages.deleteArchived({ closedBefore: Date.now() - days * DAY }).deleted
      prunedAt = Date.now()
      prunedDays = days
      if (deleted > 0) {
        retention.deleted()
      }
    } catch (error) {
      console.warn('[orchestration] agent message retention failed', error)
    }
  }
}
