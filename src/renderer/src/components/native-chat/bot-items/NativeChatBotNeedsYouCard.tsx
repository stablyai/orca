import { Check } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import type { BotRef } from '@/lib/bot-hosts'
import { cn } from '@/lib/class-names'
import { useBotForChat, useBotGroupForWorkspace } from '@/lib/bots/workspaces/bot-workspace'
import { openBotItem } from '@/components/bots/items/opening/bot-item-open'
import { botItemQuestionLine } from '#shared/bots/items/bot-item-ask'
import type { NativeChatBotAskedItem } from '#shared/native-chat/transcript/bot-chat/native-chat-bot-chat-rows'
import { useNativeChatVisualOwner } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import {
  NATIVE_CHAT_TIMELINE_ICON_SLOT_CLASS,
  NATIVE_CHAT_TIMELINE_ROW_CLASS,
  NATIVE_CHAT_TIMELINE_ROW_INTERACTIVE_CLASS,
  NativeChatTimelineRightSlot
} from '../messages/events/native-chat-timeline-row'
import { isBotAskedItemWaiting, useBotItemLiveRead } from './bot-item-live-read'

/** One asked item: plain row with orange dot + Needs you + always-visible ↗ while waiting; once
 *  resolved (answered, superseded, closed), muted check + Answered + hover-revealed ↗. Full row opens. */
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
    : t('components.native-chat.needsYou.answered', 'Answered')
  const openItem = home ? () => openBotItem(home, item.uid, ownerBotId) : null
  const content = (
    <>
      <span aria-hidden className={NATIVE_CHAT_TIMELINE_ICON_SLOT_CLASS}>
        {waiting ? (
          <span className="size-2.5 rounded-full bg-agent-question" />
        ) : (
          <Check className="size-3.5 text-chat-foreground-faint" />
        )}
      </span>
      <span
        className={cn(
          'shrink-0 whitespace-nowrap text-xs',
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
          'min-w-0 grow basis-0 truncate text-sm',
          waiting ? 'font-medium text-chat-foreground-strong' : 'text-chat-foreground-faint'
        )}
      >
        {questionLine}
      </span>
      {openItem ? <NativeChatTimelineRightSlot kind="open" revealOnHover={!waiting} /> : null}
    </>
  )
  const rowClass = cn(
    NATIVE_CHAT_TIMELINE_ROW_CLASS,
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
      data-bot-needs-you-item={item.uid}
      data-bot-needs-you-question={item.questionId}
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
      data-bot-needs-you-item={item.uid}
      data-bot-needs-you-question={item.questionId}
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
  const group = useBotGroupForWorkspace(bot ? null : (owner?.worktreeId ?? null))
  const home = bot ?? group
  // The bot that owns the items: the note's owner, else this bot's own chat's (a group owns none).
  const itemBot = home && ownerBotId ? { hostId: home.hostId, id: ownerBotId } : bot
  return (
    <div className="flex flex-col gap-1.5">
      {items.map((item) => (
        <NeedsYouRow
          key={item.questionId ?? item.uid}
          item={item}
          home={home}
          itemBot={itemBot}
          ownerBotId={ownerBotId}
        />
      ))}
    </div>
  )
}
