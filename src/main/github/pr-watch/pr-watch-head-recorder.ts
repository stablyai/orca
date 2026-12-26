import type { PREventDeliveryTrigger } from './pr-event-delivery'
import type { PRWatchServiceDeps } from './pr-watch-types'

export function createPRWatchHeadRecorder(
  deps: Pick<PRWatchServiceDeps, 'database' | 'openJournal' | 'now'>,
  deliveries: Pick<PREventDeliveryTrigger, 'owe'>,
  stopped: () => boolean
) {
  const now = deps.now ?? Date.now
  return async (
    prKey: string,
    headSha: string,
    rollup: readonly unknown[],
    isCurrentHead: boolean,
    observedAt = now()
  ): Promise<boolean> => {
    if (stopped()) {
      return false
    }
    const written = await deps.database.write({
      kind: 'head',
      read: { prKey, headSha, rollup, isCurrentHead, observedAt }
    })
    if (!stopped()) {
      for (const chatId of written.chatIds) {
        deliveries.owe(chatId, deps.openJournal(chatId))
      }
    }
    return written.final
  }
}
