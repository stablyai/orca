// The present state under an In progress item's events, as one more line of its Activity (botItemNow).
import { useMemo, useSyncExternalStore } from 'react'
import { cn } from '@/lib/class-names'
import { botTarget } from '@/lib/bot-hosts'
import { useNow } from '@/lib/window-activity/use-now'
import { useTranslate } from '@/i18n/use-translate'
import { AgentStateDot } from '@/components/agent/status/AgentStateDot'
import { useSessionFeed } from '@/components/native-chat/session/status/structured-agent-session-status-hooks'
import type { Bot } from '#shared/bot-types'
import type { BotItem } from '#shared/bots/items/bot-items'
import type { BotItemPendingComments } from '#shared/bots/items/bot-item-pending-comments'
import { botItemNow, botItemOpenPrRows, isBotItemChatQuiet } from '#shared/bots/items/bot-item-now'
import { useBotItemOffline } from '../bot-item-offline-context'
import { useBotItemNewestPrs } from '../links/use-bot-item-live-pr'
import { BOT_ITEM_RAIL_ICON, BOT_ITEM_RAIL_OVER, BOT_ITEM_RAIL_ROW } from './bot-item-activity-rail'

/** `current`: the host's latest read of the item landed. */
export function useBotItemNow(
  bot: Bot,
  item: BotItem,
  current: boolean,
  pending: BotItemPendingComments | undefined
): string | null {
  const t = useTranslate()
  const offline = useBotItemOffline()
  const now = useNow(60_000)
  const prs = useBotItemNewestPrs(useMemo(() => botItemOpenPrRows(item.links), [item.links]))
  const sessionId = item.chat.id
  const { feed, subscribe } = useSessionFeed(sessionId, botTarget(bot))
  const chatQuiet = useSyncExternalStore(
    subscribe,
    () =>
      !item.chat.gone &&
      // The feed keeps its last answer after its stream ends.
      feed.getSessionObservation(sessionId) === 'live' &&
      isBotItemChatQuiet(feed.getSnapshot().get(sessionId), now)
  )
  const commentDue = pending?.shown.some((comment) => !comment.failed) ?? false
  return current && !offline ? botItemNow(item, prs, chatQuiet && !commentDue, now, t) : null
}

export function BotItemNowRow({
  line,
  first
}: {
  line: string | null
  /** Nothing stands above it for the rail to join. */
  first: boolean
}): React.JSX.Element | null {
  if (line === null) {
    return null
  }
  return (
    <div className={cn(!first && BOT_ITEM_RAIL_OVER)}>
      <div
        role="status"
        data-bot-item-now=""
        className={cn(
          'relative flex min-w-0 items-start gap-x-2 px-4 py-1 text-[13px] leading-5 text-muted-foreground',
          BOT_ITEM_RAIL_ROW
        )}
      >
        <span
          className={cn(
            'flex h-5 w-5 shrink-0 items-center justify-center bg-[var(--bot-item-surface,var(--sidebar))]',
            BOT_ITEM_RAIL_ICON
          )}
        >
          <AgentStateDot state="idle" size="md" title={null} />
        </span>
        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{line}</span>
      </div>
    </div>
  )
}
