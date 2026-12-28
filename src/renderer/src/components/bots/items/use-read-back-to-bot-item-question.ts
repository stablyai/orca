import { useEffect } from 'react'
import type { BotItemViewRead } from './use-bot-item-view'

/** Pages back until the ask `questionId` is read: it can be older than the newest page. */
export function useReadBackToBotItemQuestion(
  { events, eventsRead, hasEarlier, loadEarlier }: BotItemViewRead,
  questionId: string | undefined
): void {
  const earliest = events[0]?.id
  const questionUnread =
    eventsRead && questionId !== undefined && !events.some((event) => event.id === questionId)
  useEffect(() => {
    if (questionUnread && hasEarlier) {
      loadEarlier()
    }
  }, [questionUnread, hasEarlier, earliest, loadEarlier])
}
