import type { useTranslate } from '@/i18n/use-translate'
import type { BotGroupSession } from './BotGroupSessionReader'

type BotGroupQueuedState = 'queued' | 'paused' | null

export function botGroupQueuedState(
  queue: BotGroupSession['queuedMessages'] | undefined,
  operationId: string
): BotGroupQueuedState {
  return !queue?.holds(operationId) ? null : queue.pausedIds.has(operationId) ? 'paused' : 'queued'
}

export function botGroupQueuedLabel(
  state: NonNullable<BotGroupQueuedState>,
  t: ReturnType<typeof useTranslate>
): string {
  return state === 'paused'
    ? t('components.native-chat.queuedMessages.paused', 'Paused')
    : t('components.native-chat.queuedMessages.queued', 'Queued')
}
