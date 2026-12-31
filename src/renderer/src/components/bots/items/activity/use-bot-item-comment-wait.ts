import { useEffect, useState, useSyncExternalStore } from 'react'
import { useNow } from '@/lib/window-activity/use-now'
import { withLocalClock } from '@/i18n/i18n'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { botTarget, type BotOnHost } from '@/lib/bot-hosts'
import type { BotItem, BotItemEvent } from '#shared/bots/items/bot-items'
import {
  botItemCommentMailOf,
  botItemCommentWaitText
} from '#shared/bots/items/bot-item-comment-wait'
import {
  createBotItemCommentWaitHoldHook,
  createBotItemSendingCueHook,
  SENDING_CUE_DELAY_MS
} from '#shared/bots/items/bot-item-pending-comment-row'
import { useSessionFeed } from '../../../native-chat/session/status/structured-agent-session-status-hooks'

const useBotItemSendingCue = createBotItemSendingCueHook({ useEffect, useState })
const useBotItemCommentWaitHold = createBotItemCommentWaitHoldHook({ useEffect, useState })

/** What the chat that has this comment is doing, a second after it was sent. */
export function useBotItemCommentWait(
  bot: BotOnHost,
  item: BotItem,
  comment: BotItemEvent,
  sentHere: boolean
): string | null {
  const t = useTranslate()
  const clockLocale = withLocalClock(useIntlLocale())
  const now = useNow(60_000)
  const mail = botItemCommentMailOf(item, comment)
  const sessionId = mail?.sessionId ?? ''
  const { feed, subscribe } = useSessionFeed(sessionId, botTarget(bot))
  // A paired host's clock can differ from this one's.
  const [showAt] = useState(
    () => (sentHere ? Date.now() : Math.min(comment.at, Date.now())) + SENDING_CUE_DELAY_MS
  )
  const shown = useBotItemSendingCue(showAt)
  const text = useSyncExternalStore(subscribe, () =>
    botItemCommentWaitText(mail, comment.at, feed.getSnapshot().get(sessionId), now, t, clockLocale)
  )
  return useBotItemCommentWaitHold(shown ? text : null)
}
