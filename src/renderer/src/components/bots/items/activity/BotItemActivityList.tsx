import { useCallback, useState } from 'react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '../../../../../../shared/bot-types'
import type { BotItem, BotItemEvent } from '../../../../../../shared/bots/items/bot-items'
import {
  botItemActivity,
  botItemLiveAskKey,
  botItemWaitEntryKey,
  type BotItemActivityEntry
} from '../../../../../../shared/bots/items/bot-item-activity'
import { showsBotItemSenderHeader } from '../../../../../../shared/bots/items/bot-item-actor-name'
import { BotItemCommentCard } from '../comments/BotItemCommentCard'
import { useBotItemOffline } from '../bot-item-offline-context'
import { BotItemWaitCard } from './BotItemWaitCard'
import { BotItemCommentWaitCard } from './BotItemCommentWaitCard'
import {
  botItemAnswerTo,
  botItemUnansweredComment
} from '../../../../../../shared/bots/items/bot-item-comment-wait'
import {
  BOT_ITEM_RAIL_FADES,
  BOT_ITEM_RAIL_GAP,
  BOT_ITEM_RAIL_OVER,
  BOT_ITEM_RAIL_UNDER
} from './bot-item-activity-rail'
import { revealBotItemComment } from '../comments/bot-item-comment-reveal'
import {
  BOT_ITEM_ACTIVITY_SLOT_ATTRIBUTE,
  BOT_ITEM_COMMENT_SLOT_ATTRIBUTE,
  useBotItemActivityWindow
} from './use-bot-item-activity-window'
import type { BotItemQuickReplyActions } from '../questions/use-bot-item-question-steps'
import { BotItemOwnFaceProvider } from './BotItemActivityCard'
import { BotItemEventCard } from './BotItemEventCard'
import { BotItemWorkerRow } from './BotItemWorkerRow'
import type { BotItemPendingComments } from '../../../../../../shared/bots/items/bot-item-pending-comments'
import { botItemPendingCommentRow } from '../../../../../../shared/bots/items/bot-item-pending-comment-row'
import { NATIVE_CHAT_QUOTE_SOURCE_PROPS } from '../../../../../../shared/native-chat/input/quotes/native-chat-quote-selection'

// Guessed heights of rows not drawn yet: a clamped comment, a one-line row, an event's card.
const COMMENT_HEIGHT = 150
const LINE_HEIGHT = 28
const EVENT_HEIGHT = 64

export function BotItemActivityList({
  bot,
  item,
  events,
  early = false,
  pending,
  quickReplies,
  onWindowDrawn
}: {
  bot: Bot
  item: BotItem
  events: readonly BotItemEvent[]
  /** `events` is only the open question: the rest is not read yet. */
  early?: boolean
  /** Comments sent from the box the host's read doesn't show yet: last, as they were sent. */
  pending?: BotItemPendingComments
  /** What the waiting question's quick replies do; absent where the item takes no comment (deleted). */
  quickReplies?: BotItemQuickReplyActions
  /** Called after windowed slots commit so a following scroller can recover from transient child shrink-clamps. */
  onWindowDrawn?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const offline = useBotItemOffline()
  const entries = botItemActivity(item, events)
  const waitKey = botItemWaitEntryKey(item, entries)
  const waitEntry = waitKey === null ? undefined : entries.find((entry) => entry.key === waitKey)
  const liveAskId = botItemLiveAskKey(entries)
  const latestBotCommentKey =
    entries.findLast((entry) => entry.kind === 'comment' && entry.event.actor.kind === 'bot')
      ?.key ?? null
  // The waiting entry shows last, as its card.
  const shown = entries.filter((entry) => entry.kind === 'comment' || entry.key !== waitKey)
  const askId = item.waitingAsk ?? item.question?.eventId
  const wait = item.status === 'waiting' ? item.wait : null
  const rows = shown.map((entry) => ({
    key: entry.key,
    estimate:
      entry.kind === 'comment'
        ? COMMENT_HEIGHT
        : entry.kind === 'event' && !showsBotItemSenderHeader(entry.event.actor)
          ? LINE_HEIGHT
          : EVENT_HEIGHT,
    // The ask the item opens on and the one being answered hold what the owner picked.
    keep:
      entry.kind === 'comment' &&
      (entry.waiting ||
        entry.event.id === askId ||
        entry.event.id === liveAskId ||
        entry.event.id === quickReplies?.steps?.askId)
  }))
  const {
    listRef: list,
    isDrawn,
    gapHeight,
    keepTouched
  } = useBotItemActivityWindow(rows, onWindowDrawn)
  // A reply's quote leads to its question, focused so Tab goes on from there.
  const jump = useCallback(
    (eventId: string) => revealBotItemComment(list.current, eventId, 'focus'),
    [list]
  )
  const unanswered = pending?.shown.at(-1)?.event ?? botItemUnansweredComment(events)
  // Null while the early question stands alone and nothing was sent: the read says what was there before.
  const [openedOn, setOpenedOn] = useState(early && !unanswered ? null : unanswered?.id)
  if (openedOn === null && (unanswered || !early)) {
    setOpenedOn(pending?.shown.length ? undefined : unanswered?.id)
  }
  // The comment a waiting card last stood under: its answer opens out of that card.
  const [waited, setWaited] = useState<{ on: string; shown: boolean } | null>(null)
  const grownId = waited === null ? undefined : botItemAnswerTo(events, waited.on)?.id
  const waitShown = waited?.shown === true && waited.on === unanswered?.id
  const onWaitShown = useCallback(
    (on: string, shown: boolean) =>
      setWaited((prev) => (shown || prev?.on === on ? { on, shown } : prev)),
    []
  )
  // The entry the line ends at: a waiting card after it counts only while it shows.
  const pendingAt = shown.length + (wait ? 1 : 0)
  const lastAt = pendingAt + (pending?.shown.length ?? 0) - 1
  const rail = (at: number): string =>
    cn(
      at > 0 && BOT_ITEM_RAIL_OVER,
      (at < lastAt || waitShown) && BOT_ITEM_RAIL_UNDER,
      at === lastAt && unanswered && BOT_ITEM_RAIL_FADES
    )
  const activityRow = (entry: BotItemActivityEntry): React.JSX.Element => {
    if (entry.kind === 'comment') {
      return (
        <BotItemCommentCard
          bot={bot}
          item={item}
          // A several-question card stays live until the host read confirms the send.
          entry={
            quickReplies?.sent?.has(entry.event.id) && quickReplies.steps?.askId !== entry.event.id
              ? { ...entry, waiting: false }
              : entry
          }
          onJump={jump}
          liveAskId={liveAskId}
          quickReplies={quickReplies}
          latest={entry.key === latestBotCommentKey}
          grows={entry.event.id === grownId}
        />
      )
    }
    if (entry.kind === 'worker') {
      return <BotItemWorkerRow link={entry.link} />
    }
    return <BotItemEventCard bot={bot} item={item} event={entry.event} />
  }
  // The rail runs through the cards' avatar column.
  return (
    <BotItemOwnFaceProvider bot={bot}>
      <div
        ref={list}
        // Comments and events quote into the item's comment box, as replies do into chat's composer.
        {...NATIVE_CHAT_QUOTE_SOURCE_PROPS}
        onPointerDownCapture={keepTouched}
        onKeyDownCapture={keepTouched}
        onClickCapture={keepTouched}
        className="@container/item-activity relative flex flex-col"
      >
        {shown.map((entry, index) => {
          const row = rows[index]!
          const drawn = isDrawn(row, index)
          return (
            <div
              key={entry.key}
              {...{ [BOT_ITEM_ACTIVITY_SLOT_ATTRIBUTE]: entry.key }}
              {...(entry.kind === 'comment'
                ? { [BOT_ITEM_COMMENT_SLOT_ATTRIBUTE]: entry.event.id }
                : null)}
              // Not drawn: the slot itself is the gap, so the reader anchor holds a node that stays.
              style={drawn ? undefined : { height: gapHeight(row) }}
              className={cn(rail(index), !drawn && BOT_ITEM_RAIL_GAP)}
            >
              {drawn ? activityRow(entry) : null}
            </div>
          )
        })}
        {wait ? (
          <div className={rail(shown.length)}>
            <BotItemWaitCard
              bot={bot}
              item={item}
              event={waitEntry?.kind === 'event' ? waitEntry.event : undefined}
              text={wait.text}
              at={wait.at}
            />
          </div>
        ) : null}
        {/* Last, as sent: never placed by this machine's clock among the host's events. */}
        {pending?.shown.map((comment, index) => {
          const row = botItemPendingCommentRow(comment, {
            entries,
            shownAnswers: quickReplies?.sent
          })
          return (
            <div key={comment.event.id} className={rail(pendingAt + index)}>
              <BotItemCommentCard
                bot={bot}
                item={item}
                entry={row.entry}
                notice={row.notice}
                offline={offline}
                onRetry={() => pending.retry(comment.event.id)}
                onDiscard={() => pending.discard(comment.event.id)}
              />
            </div>
          )
        })}
        {unanswered ? (
          <BotItemCommentWaitCard
            key={unanswered.id}
            bot={bot}
            item={item}
            comment={unanswered}
            held={unanswered.id !== openedOn}
            onShown={onWaitShown}
          />
        ) : null}
      </div>
      {/* Only an empty timeline says so: event and worker rows already show what is going on. */}
      {shown.length > 0 || wait || pending?.shown.length ? null : (
        <p className="pt-0.5 text-xs leading-[18px] text-muted-foreground">
          {t('bots.items.activity.noComments', 'No comments yet.')}
        </p>
      )}
    </BotItemOwnFaceProvider>
  )
}
