// An item's Activity on a rail: every row is the same card (BotItemActivityCard). A comment's header names
// its author; an event's header is its sentence, which starts with its actor (worker started and finished
// from the worker's record, edits, links and status changes).
import { useCallback, useRef } from 'react'
import { Play } from 'lucide-react'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { useTranslate } from '@/i18n/use-translate'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { agentTypeToIconAgent } from '../../../../../shared/agent-status/presentation/agent-type-icon-agent'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotItem, BotItemEvent } from '../../../../../shared/bots/bot-items'
import {
  botItemActivity,
  botItemLiveAskKey,
  botItemWaitEntryKey,
  botItemWorkerStopReason,
  type BotItemActivityEntry
} from '../../../../../shared/bots/bot-item-activity'
import { BotItemCommentCard } from './BotItemCommentCard'
import { BotItemWaitCard } from './BotItemWaitCard'
import { revealBotItemComment } from './bot-item-comment-reveal'
import type { BotItemQuickReplyActions } from './use-bot-item-question-steps'
import {
  BotItemActivityCard,
  BotItemActorAvatar,
  BotItemOwnFaceProvider
} from './BotItemActivityCard'
import { BOT_ITEM_ACTOR, BOT_ITEM_EVENT_BODY, BotItemEventCard } from './BotItemEventCard'
import type { BotItemPendingComments } from '../../../../../shared/bots/bot-item-pending-comments'
import { botItemPendingWordsBesideAnswers } from '../../../../../shared/bots/bot-item-sent-answers'
import { NATIVE_CHAT_QUOTE_SOURCE_PROPS } from '../../../../../shared/native-chat/input/quotes/native-chat-quote-selection'

function WorkerStartIcon({ agent }: { agent: string | undefined }): React.JSX.Element {
  const iconAgent = agentTypeToIconAgent(agent)
  const name = iconAgent ? getAgentLabel(iconAgent) : undefined
  return (
    <span
      className="flex size-5 shrink-0 items-center justify-center"
      role={name ? 'img' : undefined}
      title={name}
      aria-label={name}
    >
      {iconAgent ? (
        <AgentIcon agent={iconAgent} size={14} />
      ) : (
        <Play className="size-3" aria-hidden />
      )}
    </span>
  )
}

function WorkerBody({
  entry
}: {
  entry: Extract<BotItemActivityEntry, { kind: 'worker' }>
}): React.JSX.Element {
  const t = useTranslate()
  const title = <b className={BOT_ITEM_ACTOR}>{entry.link.title ?? entry.link.ref}</b>
  if (entry.phase === 'started') {
    return (
      <>
        {t('bots.items.activity.workerStarted', 'Worker started:')} {title}
      </>
    )
  }
  const failed = entry.link.state === 'failed' || entry.link.state === 'stopped'
  const reason = botItemWorkerStopReason(entry.link)
  return (
    <>
      {failed
        ? t('bots.items.activity.workerFailed', 'Worker stopped:')
        : t('bots.items.activity.workerFinished', 'Worker finished:')}{' '}
      {title}
      {reason ? ` - ${reason}` : null}
      {entry.link.report ? <span className="block">{entry.link.report.subject}</span> : null}
    </>
  )
}

export function BotItemActivityList({
  bot,
  item,
  events,
  pending,
  quickReplies
}: {
  bot: Bot
  item: BotItem
  events: readonly BotItemEvent[]
  /** Comments sent from the box the host's read doesn't show yet: last, as they were sent. */
  pending?: BotItemPendingComments
  /** What the waiting question's quick replies do; absent where the item takes no comment (deleted). */
  quickReplies?: BotItemQuickReplyActions
}): React.JSX.Element {
  const t = useTranslate()
  const entries = botItemActivity(item, events)
  const waitKey = botItemWaitEntryKey(item, entries)
  const waitEntry = waitKey === null ? undefined : entries.find((entry) => entry.key === waitKey)
  const liveAskId = botItemLiveAskKey(entries)
  const list = useRef<HTMLDivElement | null>(null)
  // A reply's quote leads to its question, focused so Tab goes on from there.
  const jump = useCallback(
    (eventId: string) => revealBotItemComment(list.current, eventId, 'focus'),
    []
  )
  // The rail runs through the cards' avatar column; each card sits on the panel fill over it.
  return (
    <BotItemOwnFaceProvider bot={bot}>
      <div
        ref={list}
        // Comments and events quote into the item's comment box, as replies do into chat's composer.
        {...NATIVE_CHAT_QUOTE_SOURCE_PROPS}
        className="@container/item-activity relative flex flex-col before:absolute before:inset-y-2.5 before:left-[25.5px] before:w-px before:bg-foreground/12"
      >
        {entries.map((entry) => {
          if (entry.kind === 'comment') {
            return (
              <BotItemCommentCard
                key={entry.key}
                bot={bot}
                item={item}
                // A several-question card stays live until the host read confirms the send.
                entry={
                  quickReplies?.sent?.has(entry.event.id) &&
                  quickReplies.steps?.askId !== entry.event.id
                    ? { ...entry, waiting: false }
                    : entry
                }
                onJump={jump}
                liveAskId={liveAskId}
                quickReplies={quickReplies}
              />
            )
          }
          // Shown last, as its card, while the item waits.
          if (entry.key === waitKey) {
            return null
          }
          if (entry.kind === 'worker') {
            // A worker is the agent's: its card names the agent, the worker's line is the body.
            return (
              <BotItemActivityCard
                key={entry.key}
                avatar={
                  entry.phase === 'started' ? (
                    <WorkerStartIcon agent={entry.link.agent} />
                  ) : (
                    <BotItemActorAvatar
                      bot={bot}
                      actor={{ kind: 'bot', botId: bot.id }}
                      name={bot.name}
                    />
                  )
                }
                name={bot.name}
                at={entry.at}
                quiet
              >
                <div className={BOT_ITEM_EVENT_BODY}>
                  <WorkerBody entry={entry} />
                </div>
              </BotItemActivityCard>
            )
          }
          return <BotItemEventCard key={entry.key} bot={bot} item={item} event={entry.event} />
        })}
        {item.status === 'waiting' && item.wait ? (
          <BotItemWaitCard
            bot={bot}
            item={item}
            event={waitEntry?.kind === 'event' ? waitEntry.event : undefined}
            text={item.wait.text}
            at={item.wait.at}
          />
        ) : null}
        {/* Last, as sent: never placed by this machine's clock among the host's events. */}
        {pending?.shown.map((sending) => {
          const { event, failed, intent } = sending
          const shown = intent && quickReplies?.sent?.get(intent.askId)
          const ask = intent
            ? entries.find((entry) => entry.kind === 'comment' && entry.event.id === intent.askId)
            : undefined
          const onLines =
            intent &&
            shown &&
            ask?.kind === 'comment' &&
            ask.answers &&
            intent.answers.every(
              (words, index) =>
                !words ||
                (shown[index] === words &&
                  (!ask.answers?.[index] ||
                    (intent.shape.decisions.length > 1 && ask.byOrder?.[index])))
            )
          const beside = onLines ? botItemPendingWordsBesideAnswers(sending) : null
          return (
            <BotItemCommentCard
              key={event.id}
              bot={bot}
              item={item}
              entry={beside === null ? { event } : { event, beside }}
              failed={
                failed
                  ? {
                      retry: () => pending.retry(event.id),
                      discard: () => pending.discard(event.id)
                    }
                  : undefined
              }
            />
          )
        })}
      </div>
      {entries.some((entry) => entry.kind !== 'worker' && entry.kind !== 'event') ||
      pending?.shown.length ? null : (
        <p className="pt-0.5 text-xs leading-[18px] text-muted-foreground">
          {t('bots.items.activity.noComments', 'No comments yet.')}
        </p>
      )}
    </BotItemOwnFaceProvider>
  )
}
