import { useMemo, useRef } from 'react'
import { ChevronDown, Play } from 'lucide-react'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { agentTypeToIconAgent } from '../../../../../shared/agent-status/presentation/agent-type-icon-agent'
import { formatAgentTypeLabel } from '../../../../../shared/agent-status/presentation/agent-type-label'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotItem, BotItemEvent } from '../../../../../shared/bots/bot-items'
import {
  botItemActivity,
  botItemLiveAskKey,
  botItemWaitEntryKey,
  botItemWorkerStopReason,
  type BotItemActivityEntry
} from '../../../../../shared/bots/bot-item-activity'
import {
  normalizeBotItemInitialScrollPosition,
  type BotItemInitialScrollPosition
} from '../../../../../shared/bots/bot-item-scroll-position'
import { showsBotItemSenderHeader } from '../../../../../shared/bots/bot-item-actor-name'
import { BotItemCommentCard } from './BotItemCommentCard'
import { WorkerStateIcon } from '../BotChatTreeWorkerRow'
import { botItemWorkerState } from '../../../../../shared/bots/bot-item-link-rows'
import { BotItemWaitCard } from './BotItemWaitCard'
import { revealBotItemComment } from './bot-item-comment-reveal'
import { useBotItemActivityFold } from './use-bot-item-activity-fold'
import {
  BOT_ITEM_ACTIVITY_LIST_ATTRIBUTE,
  BOT_ITEM_ACTIVITY_SLOT_ATTRIBUTE,
  BOT_ITEM_COMMENT_SLOT_ATTRIBUTE,
  useBotItemActivityWindow
} from './use-bot-item-activity-window'
import type { BotItemQuickReplyActions } from './use-bot-item-question-steps'
import {
  BotItemActivityCard,
  BotItemActorAvatar,
  BotItemOwnFaceProvider
} from './BotItemActivityCard'
import { BOT_ITEM_ACTOR, BOT_ITEM_EVENT_BODY, BotItemEventCard } from './BotItemEventCard'
import type { BotItemPendingComments } from '../../../../../shared/bots/bot-item-pending-comments'
import { botItemPendingCommentRow } from '../../../../../shared/bots/bot-item-pending-comment-row'
import { NATIVE_CHAT_QUOTE_SOURCE_PROPS } from '../../../../../shared/native-chat/input/quotes/native-chat-quote-selection'
import { NativeChatMessageTimestamp } from '../../native-chat/messages/rows/NativeChatMessageTimestamp'

type WorkerEntry = Extract<BotItemActivityEntry, { kind: 'worker' }>

function workerAgentMonogram(agent: string): string {
  const parts = agent
    .trim()
    .split(/[\s_-]+/)
    .map((part) => part.replace(/[^A-Za-z0-9]/g, ''))
    .filter(Boolean)
  if (parts.length >= 2) {
    return `${parts[0]![0]}${parts[1]![0]}`.toUpperCase()
  }
  const word = parts[0] ?? ''
  return word.slice(0, 2).toUpperCase() || '?'
}

function WorkerStartIcon({ agent }: { agent: unknown }): React.JSX.Element {
  // The desktop renderer does not parse the schema, so a non-string agent must be handled here.
  const trimmed = typeof agent === 'string' ? agent.trim() : undefined
  const knownOrCustom = trimmed && trimmed !== 'unknown' ? trimmed : null
  const iconAgent = agentTypeToIconAgent(knownOrCustom)
  const name = iconAgent
    ? getAgentLabel(iconAgent)
    : knownOrCustom
      ? formatAgentTypeLabel(knownOrCustom)
      : undefined
  return (
    <span
      className="flex h-[18px] w-5 shrink-0 items-center justify-center self-center bg-sidebar group-hover/worker-start:bg-transparent"
      role={name ? 'img' : undefined}
      title={name}
      aria-label={name}
    >
      {iconAgent ? (
        <AgentIcon agent={iconAgent} size={14} monochrome />
      ) : knownOrCustom ? (
        // Two-letter 18px/8px chip for logo-less agents (intentionally distinct from the status-row letter icon).
        <span
          className="inline-flex size-[18px] items-center justify-center rounded-[4px] bg-foreground/[0.08] text-[8px] leading-none font-semibold tracking-normal text-current"
          aria-hidden
        >
          {workerAgentMonogram(knownOrCustom)}
        </span>
      ) : (
        <Play className="size-3" aria-hidden />
      )}
    </span>
  )
}

function WorkerStartRow({
  entry,
  actor
}: {
  entry: WorkerEntry
  actor: string
}): React.JSX.Element {
  const t = useTranslate()
  const title = entry.link.title ?? entry.link.ref
  const started = t(
    'bots.items.activity.startedAfterActor',
    `· ${t('bots.items.activity.workerStarted', 'Worker started:')}`,
    { fallbackLng: false }
  )
  return (
    <div className="@container/worker-start" title={`${actor} ${started} ${title}`}>
      <div className="group/worker-start relative grid min-h-6 grid-cols-[20px_minmax(0,1fr)] items-start gap-x-2 rounded-md px-4 py-1 text-[13px] leading-5 text-muted-foreground hover:bg-foreground/[0.04] @min-[380px]/worker-start:grid-cols-[20px_minmax(0,1fr)_auto]">
        <WorkerStartIcon agent={entry.link.agent} />
        <span className="line-clamp-2 min-w-0 [overflow-wrap:anywhere]">
          <b className={BOT_ITEM_ACTOR}>{actor}</b> {started}{' '}
          <b className={BOT_ITEM_ACTOR}>{title}</b>
        </span>
        <NativeChatMessageTimestamp
          timestamp={entry.at}
          className="col-start-2 text-2xs leading-4 whitespace-nowrap text-muted-foreground @min-[380px]/worker-start:col-start-3 @min-[380px]/worker-start:pt-0.5 @min-[380px]/worker-start:leading-5"
        />
      </div>
    </div>
  )
}

function WorkerFinishBody({ entry }: { entry: WorkerEntry }): React.JSX.Element {
  const t = useTranslate()
  const title = <b className={BOT_ITEM_ACTOR}>{entry.link.title ?? entry.link.ref}</b>
  const failed = entry.link.state === 'failed' || entry.link.state === 'stopped'
  const reason = botItemWorkerStopReason(entry.link)
  return (
    <div className="flex items-start gap-1.5">
      <span aria-hidden className="flex h-5 w-3.5 shrink-0 items-center justify-center">
        <WorkerStateIcon state={botItemWorkerState(entry.link.state)} />
      </span>
      <div className="min-w-0 space-y-0.5">
        <p className="text-pretty">
          {failed
            ? t('bots.items.activity.workerFailed', 'Worker stopped:')
            : t('bots.items.activity.workerFinished', 'Worker finished:')}{' '}
          {title}
        </p>
        {reason ? <p className="text-pretty">{reason}</p> : null}
        {entry.link.report ? <p>{entry.link.report.subject}</p> : null}
      </div>
    </div>
  )
}

// Guessed heights of rows not drawn yet: a clamped comment, a one-line row, an event's card.
const COMMENT_HEIGHT = 150
const LINE_HEIGHT = 28
const EVENT_HEIGHT = 64
// A card's fill over the rail, inside its margins.
const GAP =
  'relative after:absolute after:inset-x-0 after:inset-y-1.5 after:rounded-[12px] after:bg-sidebar'

export function BotItemActivityList({
  bot,
  item,
  events,
  pending,
  quickReplies,
  onWindowDrawn,
  initialScrollPosition: initialScrollPositionProp,
  refreshed = true,
  hasEarlier = false,
  onLoadEarlier,
  onExpandEarlier,
  readerMovedRef
}: {
  bot: Bot
  item: BotItem
  events: readonly BotItemEvent[]
  /** Comments sent from the box the host's read doesn't show yet: last, as they were sent. */
  pending?: BotItemPendingComments
  /** What the waiting question's quick replies do; absent where the item takes no comment (deleted). */
  quickReplies?: BotItemQuickReplyActions
  /** Called after windowed slots commit so a following scroller can recover from transient child shrink-clamps. */
  onWindowDrawn?: () => void
  /** Where Activity opens initially; keeps the target region drawn and folds earlier rows under 'last-reply'. */
  initialScrollPosition?: BotItemInitialScrollPosition
  /** True once the host read for this visit has landed; allows one cached->fresh fold update if reader hasn't moved. */
  refreshed?: boolean
  /** Host has older activity pages beyond the loaded events. */
  hasEarlier?: boolean
  onLoadEarlier?: () => void
  /** Called when folded earlier rows are expanded so tail-follow stops pulling the reader down. */
  onExpandEarlier?: () => void
  /** Shared reader-movement flag so cached->fresh reads never refold after user interaction. */
  readerMovedRef?: React.RefObject<boolean>
}): React.JSX.Element {
  const t = useTranslate()
  const storedScrollPosition = useAppStoreKey(
    'settings',
    (settings) => settings?.botItemInitialScrollPosition
  )
  const viewerAccountId = useAppStoreKey(
    'orcaProfileAuthStatus',
    (orcaProfileAuthStatus) => orcaProfileAuthStatus?.cloud?.userId
  )
  const initialScrollPosition =
    initialScrollPositionProp ?? normalizeBotItemInitialScrollPosition(storedScrollPosition)
  const viewer = useMemo(
    () => ({ shareViewer: bot.shareViewer, viewerAccountId }),
    [bot.shareViewer, viewerAccountId]
  )
  const listRef = useRef<HTMLDivElement | null>(null)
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
  const waitingLoading =
    hasEarlier && askId !== undefined && !events.some((event) => event.id === askId)
  const {
    earlierFolded,
    earlierCount,
    shownEntries,
    shownIndexOffset,
    expandFromIndex,
    initialAnchorIndex,
    expandEarlier
  } = useBotItemActivityFold({
    listRef,
    entries: shown,
    initialScrollPosition,
    viewer,
    waitingLoading,
    refreshed,
    onExpandEarlier,
    readerMovedRef
  })
  const wait = item.status === 'waiting' ? item.wait : null
  const rows = shownEntries.map((entry) => ({
    key: entry.key,
    estimate:
      entry.kind === 'comment'
        ? COMMENT_HEIGHT
        : (entry.kind === 'worker' && entry.phase === 'started') ||
            (entry.kind === 'event' && !showsBotItemSenderHeader(entry.event.actor))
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
    listRef: windowListRef,
    isDrawn,
    gapHeight,
    keepTouched
  } = useBotItemActivityWindow(rows, { initialAnchorIndex, onWindowDrawn })
  const setListRef = (node: HTMLDivElement | null): void => {
    listRef.current = node
    windowListRef.current = node
  }
  // A reply's quote leads to its question, focused so Tab goes on from there.
  const jump = (eventId: string): void => revealBotItemComment(listRef.current, eventId, 'focus')
  const activityRow = (entry: BotItemActivityEntry, fullIndex: number): React.JSX.Element => {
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
          latest={
            initialScrollPosition === 'last-reply'
              ? expandFromIndex !== null && fullIndex >= expandFromIndex
              : entry.key === latestBotCommentKey
          }
        />
      )
    }
    if (entry.kind === 'worker') {
      if (entry.phase === 'started') {
        return <WorkerStartRow entry={entry} actor={bot.name} />
      }
      return (
        <BotItemActivityCard
          avatar={
            <BotItemActorAvatar bot={bot} actor={{ kind: 'bot', botId: bot.id }} name={bot.name} />
          }
          name={bot.name}
          at={entry.at}
          quiet
        >
          <div className={BOT_ITEM_EVENT_BODY}>
            <WorkerFinishBody entry={entry} />
          </div>
        </BotItemActivityCard>
      )
    }
    return <BotItemEventCard bot={bot} item={item} event={entry.event} />
  }
  // The rail runs through the cards' avatar column; each card sits on the panel fill over it.
  return (
    <BotItemOwnFaceProvider bot={bot}>
      {earlierFolded ? (
        <Button variant="ghost" size="xs" onClick={expandEarlier}>
          <ChevronDown className="size-3.5" aria-hidden />
          {t('bots.items.view.showEarlierCount', 'Show {{count}} earlier', {
            count: earlierCount
          })}
        </Button>
      ) : hasEarlier && onLoadEarlier ? (
        <Button variant="ghost" size="xs" onClick={onLoadEarlier}>
          {t('bots.items.view.showEarlier', 'Show earlier')}
        </Button>
      ) : null}
      <div
        ref={setListRef}
        {...{ [BOT_ITEM_ACTIVITY_LIST_ATTRIBUTE]: '' }}
        // Comments and events quote into the item's comment box, as replies do into chat's composer.
        {...NATIVE_CHAT_QUOTE_SOURCE_PROPS}
        onPointerDownCapture={keepTouched}
        onKeyDownCapture={keepTouched}
        onClickCapture={keepTouched}
        className="@container/item-activity relative flex flex-col before:absolute before:inset-y-2.5 before:left-[25.5px] before:w-px before:bg-foreground/12"
      >
        {shownEntries.map((entry, index) => {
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
              className={drawn ? undefined : GAP}
            >
              {drawn ? activityRow(entry, shownIndexOffset + index) : null}
            </div>
          )
        })}
        {wait ? (
          <BotItemWaitCard
            bot={bot}
            item={item}
            event={waitEntry?.kind === 'event' ? waitEntry.event : undefined}
            text={wait.text}
            at={wait.at}
          />
        ) : null}
        {/* Last, as sent: never placed by this machine's clock among the host's events. */}
        {pending?.shown.map((comment) => {
          const row = botItemPendingCommentRow(comment, {
            entries,
            shownAnswers: quickReplies?.sent
          })
          return (
            <BotItemCommentCard
              key={comment.event.id}
              bot={bot}
              item={item}
              entry={row.entry}
              notice={row.notice}
              onRetry={() => pending.retry(comment.event.id)}
              onDiscard={() => pending.discard(comment.event.id)}
            />
          )
        })}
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
