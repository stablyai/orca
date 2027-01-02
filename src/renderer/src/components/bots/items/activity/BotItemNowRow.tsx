// The present state under an In progress item's events, as one more line of its Activity (botItemNow).
import { useMemo, useSyncExternalStore } from 'react'
import { cn } from '@/lib/class-names'
import { botTarget } from '@/lib/bot-hosts'
import { useNow } from '@/lib/window-activity/use-now'
import { useTranslate } from '@/i18n/use-translate'
import { AgentStateDot } from '@/components/agent/status/AgentStateDot'
import { useSessionFeed } from '@/components/native-chat/session/status/structured-agent-session-status-hooks'
import { useGitHubLinkPeekPrState } from '@/components/native-chat/links/previews/NativeChatGitHubLinkPeek'
import type { Bot } from '#shared/bot-types'
import type { BotItem } from '#shared/bots/items/bot-items'
import {
  botItemNow,
  botItemOpenPrRows,
  isBotItemChatQuiet,
  type BotItemNow
} from '#shared/bots/items/bot-item-now'
import { WorkerStateIcon } from '../../chat-tree/BotChatTreeWorkerRow'
import { useBotItemNewestPrs } from '../links/use-bot-item-live-pr'
import { botItemChatTarget } from '../opening/bot-item-chat-target'
import { BOT_ITEM_RAIL_ICON, BOT_ITEM_RAIL_ROW } from './bot-item-activity-rail'

/** `known`: the item shown is the host's read, and the host answers. */
export function useBotItemNow(bot: Bot, item: BotItem, known: boolean): BotItemNow | null {
  const t = useTranslate()
  const now = useNow(60_000)
  const prs = useBotItemNewestPrs(useMemo(() => botItemOpenPrRows(item.links), [item.links]))
  const sessionId = botItemChatTarget(bot, item).sessionId ?? ''
  const { feed, subscribe } = useSessionFeed(sessionId, botTarget(bot))
  const chatQuiet = useSyncExternalStore(subscribe, () =>
    isBotItemChatQuiet(feed.getSnapshot().get(sessionId))
  )
  const line = known ? botItemNow(item, prs, chatQuiet, now, t) : null
  // The chip's own lookup can know first that the PR closed.
  const peeked = useGitHubLinkPeekPrState(line?.prUrl ?? null, false)
  return peeked === 'merged' || peeked === 'closed' ? null : line
}

export function BotItemNowRow({ line }: { line: BotItemNow }): React.JSX.Element {
  return (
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
        {line.live ? (
          <WorkerStateIcon state="running" />
        ) : (
          <AgentStateDot state="idle" size="md" title={null} />
        )}
      </span>
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{line.text}</span>
    </div>
  )
}
