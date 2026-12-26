import { Check } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import type { BotRef } from '@/lib/bot-hosts'
import { cn } from '@/lib/class-names'
import { openBotItem } from '@/components/bots/items/bot-item-open'
import { botItemQuestionLine } from '#shared/bots/items/bot-item-ask'
import type { NativeChatBotAskedItem } from '#shared/native-chat/transcript/bot-chat/native-chat-bot-chat-rows'
import { useNativeChatVisualOwner } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import {
  NATIVE_CHAT_TIMELINE_ICON_SLOT_CLASS,
  NATIVE_CHAT_TIMELINE_ROW_CLASS,
  NATIVE_CHAT_TIMELINE_ROW_INTERACTIVE_CLASS,
  NativeChatTimelineRightSlot
} from '../messages/events/native-chat-timeline-row'
import { botHostPairsAnswers, botItemInlineAsk, useBotAskOwners } from './bot-item-inline-ask'
import {
  isBotAskedItemWaiting,
  useBotAskTakenAnswer,
  useBotItemLiveRead
} from './bot-item-live-read'
import { NativeChatBotAskAnswer } from './NativeChatBotAskAnswer'

/** An asked item's line: plain row with orange dot + Needs you + always-visible ↗ while waiting; once
 *  resolved (answered, superseded, closed), muted check + Answered + hover-revealed ↗. Full row opens. */
function NeedsYouLine({
  title,
  questionLine,
  waiting,
  answer,
  wraps = false,
  openItem
}: {
  title: string
  questionLine: string
  waiting: boolean
  /** The answer the host took on this device. */
  answer?: string | null
  /** Answerable in place, so no word of the question is cut. */
  wraps?: boolean
  openItem: (() => void) | null
}): React.JSX.Element {
  const t = useTranslate()
  const status = waiting
    ? t('components.native-chat.needsYou.tag', 'Needs you')
    : t('components.native-chat.needsYou.answered', 'Answered')
  const statusLabel = answer ? `${status} · ${answer}` : status
  const content = (
    <>
      <span aria-hidden className={cn(NATIVE_CHAT_TIMELINE_ICON_SLOT_CLASS, wraps && 'mt-0.5')}>
        {waiting ? (
          <span className="size-2.5 rounded-full bg-agent-question" />
        ) : (
          <Check className="size-3.5 text-chat-foreground-faint" />
        )}
      </span>
      <span
        className={cn(
          'shrink-0 whitespace-nowrap text-xs',
          answer && 'max-w-1/2 truncate',
          wraps && 'leading-5',
          waiting
            ? 'font-medium text-agent-question-text dark:text-agent-question'
            : 'text-chat-foreground-faint'
        )}
      >
        {statusLabel}
      </span>
      <span
        title={title}
        className={cn(
          'min-w-0 grow basis-0 text-sm',
          wraps ? 'leading-5 whitespace-pre-line [overflow-wrap:anywhere]' : 'truncate',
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
    wraps && 'items-start py-1',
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

type NeedsYouRowProps = {
  item: NativeChatBotAskedItem
  home: BotRef | null
  itemBot: BotRef | null
  ownerBotId?: string
}

function NeedsYouRow({ item, home, itemBot, ownerBotId }: NeedsYouRowProps): React.JSX.Element {
  const live = useBotItemLiveRead(itemBot, item.uid)
  const openItem = home ? () => openBotItem(home, item.uid, ownerBotId) : null
  const ask = itemBot && botHostPairsAnswers(itemBot) ? botItemInlineAsk(item, live) : null
  const taken = useBotAskTakenAnswer(itemBot, item.uid, item.questionId)
  const waiting = ask ? taken === null : isBotAskedItemWaiting(item, live)
  const answerable = waiting ? ask : null
  // One line through every state, so the keyboard can rest on it.
  return (
    <div data-bot-needs-you-row="" className="flex flex-col">
      <NeedsYouLine
        title={item.question}
        questionLine={ask?.question ?? (botItemQuestionLine(item.question) || item.question)}
        waiting={waiting}
        answer={waiting ? null : taken}
        wraps={answerable !== null}
        openItem={openItem}
      />
      {answerable && itemBot ? (
        <NativeChatBotAskAnswer
          bot={itemBot}
          uid={item.uid}
          ask={answerable}
          lastEventId={live?.lastEventId ?? null}
        />
      ) : null}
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
  const { home, itemBotOf } = useBotAskOwners(useNativeChatVisualOwner())
  const itemBot = itemBotOf(ownerBotId)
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
