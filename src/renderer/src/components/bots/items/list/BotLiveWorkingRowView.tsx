// Read-only live working row shown inside the In progress group for running chats, workers and runs
// that have no matching `working` bot item yet. No checkbox and no item status actions.
import { memo } from 'react'
import { AgentWorkingSpinner } from '@/components/agent/status/AgentWorkingSpinner'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { cn } from '@/lib/class-names'
import { useNow } from '@/lib/window-activity/use-now'
import type { Bot } from '#shared/bot-types'
import type { BotLiveWorkingRow } from '#shared/bots/items/bot-item-live-working'
import type { BotSearchRange } from '#shared/bots/sidebar/bot-sidebar-search'
import { CONNECTOR_SOURCE_NAMES } from '#shared/connectors/external-conversation-link'
import { formatNativeChatDuration } from '#shared/native-chat/transcript/turns/native-chat-turn-status'
import { actionFor } from '../../needs-you/BotNeedRow'
import { BotSearchMarkedText } from '../../sidebar/rows/BotSearchResultRow'
import { BotItemRowFace } from './BotItemRowFace'
import { BOT_ITEM_ROW_FOCUS_RING } from './bot-item-row-hover-actions'

export function botLiveWorkingTitle(row: BotLiveWorkingRow, t: Translate): string {
  if (row.title) {
    return row.title
  }
  if (row.isHomeChat) {
    return t('bots.items.homeChat', 'Home Chat')
  }
  if (row.kind === 'worker') {
    return t('bots.activity.worker', 'Worker')
  }
  if (row.kind === 'thread' && row.threadSource) {
    return t('bots.activity.thread', '{{source}} thread', {
      source: CONNECTOR_SOURCE_NAMES[row.threadSource]
    })
  }
  return t('bots.chats.untitled', 'New chat')
}

function LiveWorkingElapsed({ startedAt }: { startedAt: number }): React.JSX.Element {
  const t = useTranslate()
  const now = useNow(1_000, true)
  return (
    <span className="shrink-0 text-xs tabular-nums text-muted-foreground @max-[284px]:hidden">
      {formatNativeChatDuration(Math.max(0, (now - startedAt) / 1000), t)}
    </span>
  )
}

export const BotLiveWorkingRowView = memo(function BotLiveWorkingRowView({
  row,
  face = null,
  place = null,
  disabled = false,
  searchRanges,
  enterTarget = false,
  index,
  rowTakesFocus = false,
  onOpen
}: {
  row: BotLiveWorkingRow
  face?: Bot | null
  place?: string | null
  disabled?: boolean
  searchRanges?: readonly BotSearchRange[]
  enterTarget?: boolean
  index?: number
  rowTakesFocus?: boolean
  onOpen: (row: BotLiveWorkingRow) => void
}): React.JSX.Element {
  const t = useTranslate()
  const title = botLiveWorkingTitle(row, t)
  const agentLabel = row.agent ? getAgentLabel(row.agent) : null
  const subtitleParts = [row.botName, agentLabel !== row.botName ? agentLabel : null, place].filter(
    (part): part is string => Boolean(part)
  )
  const subtitle = subtitleParts.join(' · ')
  return (
    <div
      role="listitem"
      data-bot-live-working={row.kind}
      data-bot-live-index={index}
      tabIndex={rowTakesFocus ? -1 : undefined}
      className={cn(
        'group/item relative flex min-w-0 items-start gap-2 rounded-sm px-2 py-1 hover:bg-accent has-[:focus-visible]:bg-accent',
        BOT_ITEM_ROW_FOCUS_RING,
        enterTarget &&
          '[[data-bot-items-scroller]:has([data-bot-items-search-input]:focus)_&]:bg-accent'
      )}
    >
      <span className="flex h-5 w-4 shrink-0 items-center justify-center">
        <AgentWorkingSpinner size={12} />
      </span>
      {face ? <BotItemRowFace bot={face} /> : null}
      <button
        type="button"
        data-bot-live-open=""
        disabled={disabled}
        aria-label={actionFor(t, t('bots.needs.open', 'Open'), title)}
        className="min-w-0 flex-1 cursor-pointer text-left focus-visible:outline-none disabled:cursor-default"
        onClick={() => onOpen(row)}
      >
        <span className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-[13px] leading-5 text-foreground">
            {searchRanges && searchRanges.length > 0 ? (
              <BotSearchMarkedText text={title} ranges={searchRanges} />
            ) : (
              title
            )}
          </span>
          {row.startedAt !== null ? <LiveWorkingElapsed startedAt={row.startedAt} /> : null}
        </span>
        {subtitle ? (
          <span className="block truncate text-xs leading-4 text-muted-foreground">{subtitle}</span>
        ) : null}
      </button>
    </div>
  )
})
