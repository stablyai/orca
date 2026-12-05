// Open-question section inside the chat dock popover: fixed header (orange dot, muted #number,
// plain truncated title, and compact "‹ 1/n ›" pager when 2+ questions) over a fixed-height
// scrollable body reusing the real BotItemCommentCard / BotItemQuickReplyRows and answer path.
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { useLatestHandler } from '@/lib/use-latest-handler'
import type { Bot } from '../../../../../shared/bot-types'
import { formatBotItemNumber, type BotItem } from '../../../../../shared/bots/bot-items'
import { botItemActivity } from '../../../../../shared/bots/bot-item-activity'
import { BotItemCommentCard } from '@/components/bots/items/BotItemCommentCard'
import { BOT_ITEM_HEADER_TITLE_CLASS } from '@/components/bots/items/BotItemHeader'
import { openBotItem } from '@/components/bots/items/bot-item-open'
import { cn } from '@/lib/class-names'
import { useBotItemPendingComments } from '@/components/bots/items/use-bot-item-pending-comments'
import { useBotItemQuestionSteps } from '@/components/bots/items/use-bot-item-question-steps'
import { useBotItemView } from '@/components/bots/items/use-bot-item-view'
import { workerDockScrollFade } from '../tools/tasks/dock/worker-dock-scroll-anchor'
import { botChatOpenQuestionFallbackEntry } from './bot-chat-open-questions'

export type BotChatOpenQuestionsProp = {
  bot: Bot
  items: readonly BotItem[]
  onAnswered: (uid: string, eventId: string) => void
  onAnswerFailed?: (uid: string, eventId: string) => void
}

function BotChatOpenQuestionBody({
  bot,
  item,
  onAnswered,
  onAnswerFailed
}: {
  bot: Bot
  item: BotItem
  onAnswered: (item: BotItem, eventId: string) => void
  onAnswerFailed?: (item: BotItem, eventId: string) => void
}): React.JSX.Element | null {
  const view = useBotItemView(bot, item.uid, item)
  const liveItem = view.item ?? item
  const askEventId = liveItem.question?.eventId ?? item.question?.eventId ?? ''
  const pending = useBotItemPendingComments(bot, item.uid, view.events, () => {
    if (askEventId) {
      onAnswerFailed?.(item, askEventId)
    }
  })
  const sendComment: Parameters<typeof useBotItemQuestionSteps>[3] = (
    text,
    paths = [],
    questionId,
    plain,
    skills,
    skipped,
    intent
  ) => {
    const resolvedQuestionId = questionId ?? (askEventId || undefined)
    pending.send(
      text,
      paths,
      view.events.at(-1)?.id ?? liveItem.lastEventId,
      resolvedQuestionId,
      plain,
      skills,
      skipped,
      intent
    )
    // A partial multi-question send leaves the remaining lines open on the host; keep the item in the pill.
    if (askEventId && !plain && (!skipped || skipped.length === 0)) {
      onAnswered(item, askEventId)
    }
  }
  const sendLatest = useLatestHandler(sendComment)
  const { steps, sent, quick } = useBotItemQuestionSteps(
    bot,
    liveItem,
    view.events,
    sendLatest,
    pending.shown,
    view.eventsRead,
    false
  )
  const quickReplies = useMemo(() => ({ send: quick, steps, sent }), [quick, steps, sent])
  const waitingEntry = useMemo(() => {
    if (view.eventsRead) {
      const activity = botItemActivity(liveItem, view.events)
      const waiting = activity.findLast(
        (entry): entry is Extract<typeof entry, { kind: 'comment' }> =>
          entry.kind === 'comment' && entry.waiting === true
      )
      if (waiting) {
        return waiting
      }
    }
    return botChatOpenQuestionFallbackEntry(liveItem)
  }, [view.eventsRead, liveItem, view.events])

  if (!waitingEntry) {
    return null
  }
  return (
    <BotItemCommentCard
      bot={bot}
      item={liveItem}
      entry={waitingEntry}
      quickReplies={quickReplies}
      surface="popover"
    />
  )
}

export function BotChatOpenQuestionCard({
  bot,
  items,
  activeIndex,
  onActiveIndexChange,
  onAnswered,
  onAnswerFailed
}: {
  bot: Bot
  items: readonly BotItem[]
  activeIndex: number
  onActiveIndexChange: (index: number) => void
  onAnswered: (item: BotItem, eventId: string) => void
  onAnswerFailed?: (item: BotItem, eventId: string) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const scroller = useRef<HTMLDivElement | null>(null)
  const [fade, setFade] = useState<string | undefined>(undefined)
  const total = items.length
  const safeIndex = Math.min(Math.max(0, activeIndex), Math.max(0, total - 1))
  const current = items[safeIndex]
  const refade = useLatestHandler(() =>
    setFade(scroller.current ? workerDockScrollFade(scroller.current) : undefined)
  )
  const currentKey = current ? `${current.uid}:${current.question?.eventId ?? ''}` : ''
  useLayoutEffect(() => {
    const node = scroller.current
    if (!node) {
      return
    }
    node.scrollTop = 0
    refade()
    if (typeof ResizeObserver === 'undefined') {
      return
    }
    const observer = new ResizeObserver(refade)
    observer.observe(node)
    if (node.firstElementChild) {
      observer.observe(node.firstElementChild)
    }
    return () => observer.disconnect()
  }, [currentKey, refade])

  if (!current) {
    return null
  }

  return (
    <div data-bot-chat-open-question="" className="pt-3 font-sans">
      <div className="mb-2 flex min-w-0 items-center gap-2 px-4">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span aria-hidden className="size-2 shrink-0 rounded-full bg-agent-question" />
          <button
            type="button"
            data-bot-chat-question-title=""
            title={current.title}
            className={cn(
              BOT_ITEM_HEADER_TITLE_CLASS,
              'min-w-0 max-w-full flex-[0_1_auto] truncate rounded-sm text-left outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring'
            )}
            onClick={() => openBotItem(bot, current.uid)}
          >
            <span className="font-normal tabular-nums text-muted-foreground">
              {formatBotItemNumber(current.number)}
            </span>{' '}
            {current.title}
          </button>
        </div>
        {total > 1 ? (
          <span
            role="group"
            aria-label={t('components.native-chat.botQuestions.pager', 'Question pager')}
            data-bot-chat-question-pager=""
            className="ml-auto inline-flex shrink-0 items-center gap-px"
          >
            <button
              type="button"
              aria-label={t('components.native-chat.botQuestions.previous', 'Previous question')}
              disabled={safeIndex === 0}
              className="inline-flex h-5 w-[18px] shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-foreground/8 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-32 motion-reduce:transition-none"
              onClick={() => onActiveIndexChange(Math.max(0, safeIndex - 1))}
            >
              <ChevronLeft className="size-3" aria-hidden />
            </button>
            <span
              data-bot-chat-question-page=""
              className="select-none px-0.5 text-2xs leading-5 font-medium whitespace-nowrap tabular-nums text-muted-foreground"
            >
              {`${safeIndex + 1}/${total}`}
            </span>
            <button
              type="button"
              aria-label={t('components.native-chat.botQuestions.next', 'Next question')}
              disabled={safeIndex >= total - 1}
              className="inline-flex h-5 w-[18px] shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-foreground/8 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-32 motion-reduce:transition-none"
              onClick={() => onActiveIndexChange(Math.min(total - 1, safeIndex + 1))}
            >
              <ChevronRight className="size-3" aria-hidden />
            </button>
          </span>
        ) : null}
      </div>
      {/* Fixed height (~233px) fits a 2-line context, 2-line question, 3 one-line options and Other…
          so the header and pager never move between questions; taller content scrolls inside. */}
      <div
        ref={scroller}
        data-bot-chat-question-scroll=""
        className="scrollbar-sleek scrollbar-hover-only h-[235px] overflow-x-hidden overflow-y-scroll overscroll-contain pr-2.5 pb-1 pl-4"
        style={{ maskImage: fade }}
        onScroll={refade}
      >
        <BotChatOpenQuestionBody
          key={currentKey}
          bot={bot}
          item={current}
          onAnswered={onAnswered}
          onAnswerFailed={onAnswerFailed}
        />
      </div>
    </div>
  )
}
