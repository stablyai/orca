import { useTranslate } from '@/i18n/use-translate'
import type { BotRef } from '@/lib/bot-hosts'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { cn } from '@/lib/class-names'
import { useBotForChat, useBotGroupForWorkspace } from '@/components/bots/bot-workspace'
import { openBotItem } from '@/components/bots/items/bot-item-open'
import { BotItemStatusIcon } from '@/components/bots/items/BotItemStatusIcon'
import { botItemStatusName } from '@/components/bots/items/bot-item-status-name'
import { botItemQuestionLine } from '../../../../../shared/bots/bot-item-ask'
import type { NativeChatBotAskedItem } from '../../../../../shared/native-chat/transcript/bot-chat/native-chat-bot-chat-rows'
import { useNativeChatVisualOwner } from '../media/visuals/native-chat-visual-owner'
import {
  NATIVE_CHAT_TIMELINE_ICON_SLOT_CLASS,
  NATIVE_CHAT_TIMELINE_ROW_CLASS,
  NATIVE_CHAT_TIMELINE_ROW_INTERACTIVE_CLASS,
  NativeChatTimelineRightSlot
} from '../messages/events/native-chat-timeline-row'
import { isBotAskedItemWaiting, useBotItemLiveRead } from './bot-item-live-read'

/** One asked item: plain row with orange dot + Needs you + always-visible ↗ while waiting; once
 *  resolved (answered, superseded, closed), status icon + status + hover-revealed ↗. Full row opens. */
function NeedsYouRow({
  item,
  home,
  itemBot,
  ownerBotId
}: {
  item: NativeChatBotAskedItem
  home: BotRef | null
  itemBot: BotRef | null
  ownerBotId?: string
}): React.JSX.Element {
  const t = useTranslate()
  const live = useBotItemLiveRead(itemBot, item.uid)
  const waiting = isBotAskedItemWaiting(item, live)
  const questionLine = botItemQuestionLine(item.question) || item.question
  const statusLabel = waiting
    ? t('components.native-chat.needsYou.tag', 'Needs you')
    : botItemStatusName(live!.status, t)
  const openItem = home ? () => openBotItem(home, item.uid, ownerBotId) : null
  const content = (
    <>
      <span aria-hidden className={NATIVE_CHAT_TIMELINE_ICON_SLOT_CLASS}>
        {waiting ? (
          <span className="size-2.5 rounded-full bg-agent-question" />
        ) : (
          <BotItemStatusIcon status={live!.status} stale />
        )}
      </span>
      <span
        className={cn(
          'min-w-0 text-xs [overflow-wrap:anywhere] @[28em]/ask:max-w-[40%] @[28em]/ask:shrink-0',
          waiting
            ? 'font-medium text-agent-question-text dark:text-agent-question'
            : 'text-chat-foreground-faint'
        )}
      >
        {statusLabel}
      </span>
      <span
        title={item.question}
        className={cn(
          'order-last col-span-full line-clamp-3 min-w-0 grow text-sm leading-5 text-pretty [overflow-wrap:anywhere] @[28em]/ask:order-none @[28em]/ask:line-clamp-2',
          waiting ? 'font-medium text-chat-foreground-strong' : 'text-chat-foreground'
        )}
      >
        {questionLine}
      </span>
      {openItem ? <NativeChatTimelineRightSlot kind="open" revealOnHover={!waiting} /> : null}
    </>
  )
  const rowClass = cn(
    NATIVE_CHAT_TIMELINE_ROW_CLASS,
    'grid grid-cols-[auto_minmax(0,1fr)_auto] gap-y-0.5 py-1 @max-[10em]/ask:gap-x-1 @[28em]/ask:flex @[28em]/ask:py-0',
    openItem &&
      cn(
        NATIVE_CHAT_TIMELINE_ROW_INTERACTIVE_CLASS,
        'cursor-pointer text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring'
      )
  )
  return openItem ? (
    <button
      type="button"
      data-bot-needs-you=""
      data-bot-needs-you-state={waiting ? 'waiting' : 'resolved'}
      aria-label={`${statusLabel}: ${questionLine}`}
      className={rowClass}
      onClick={openItem}
    >
      {content}
    </button>
  ) : (
    <div
      data-bot-needs-you=""
      data-bot-needs-you-state={waiting ? 'waiting' : 'resolved'}
      className={rowClass}
    >
      {content}
    </div>
  )
}

export function NativeChatBotNeedsYouCards({
  items,
  ownerBotId
}: {
  items: readonly NativeChatBotAskedItem[]
  ownerBotId?: string
}): React.JSX.Element {
  const owner = useNativeChatVisualOwner()
  const bot = useBotForChat(owner)
  const group = useBotGroupForWorkspace(
    bot ? null : (owner?.worktreeId ?? null),
    owner ? getRuntimeTargetHostId(owner.target) : undefined
  )
  const home = bot ?? group
  // The bot that owns the items: the note's owner, else this bot's own chat's (a group owns none).
  const itemBot = home && ownerBotId ? { hostId: home.hostId, id: ownerBotId } : bot
  return (
    <div className="@container/ask flex flex-col gap-1.5 text-sm">
      {items.map((item) => (
        <NeedsYouRow
          key={`${item.uid}:${item.questionId ?? ''}`}
          item={item}
          home={home}
          itemBot={itemBot}
          ownerBotId={ownerBotId}
        />
      ))}
    </div>
  )
}
