// The row Orca leaves in the chat that asked or handed work to a bot: who it went
// to, which kind, and its answer or why it wasn't sent, read from Orca's record as that bot's chat changes.
import { cn } from '@/lib/class-names'
import { callBotRpc } from '@/lib/bot-hosts'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import { useEffect, useState } from 'react'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { openBotHomeTab, useBots } from '@/lib/bot-catalog'
import { openBotSession } from '../bots/chats/bot-session-open'
import { useWorktreeActivityStatus } from '@/components/sidebar/workspace-card/activity/use-worktree-activity-status'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { Bot } from '#shared/bot-types'
import {
  botRequestCardRereads,
  type BotRequestCard,
  type BotRequestCardReading
} from '#shared/bots/requests/bot-request-card'
import { BoundedMap } from '#shared/collections/bounded-map'
import { foldBotRequestMail } from './bot-request-folded-mail'
import { askedBotFace, botRequestDetails, useAnswerLine } from './bot-request-answer-details'
import {
  BOT_REQUEST_CARD_COPY,
  botRequestCardView,
  sentRequestHeading,
  type BotRequestCardSay
} from '#shared/bots/requests/bot-request-card-view'
import type { BotCardCopyValues } from '#shared/native-chat/bot-cards/bot-card-copy'
import { NativeChatEventRow } from './messages/events/NativeChatEventRow'
import { NativeChatClientAskRequestCard } from './NativeChatClientAskRequestCard'
import { NATIVE_CHAT_INLINE_NAME } from './messages/events/native-chat-inline-chip'
import {
  NativeChatRequestSubject,
  sentRequestCopy
} from './messages/events/NativeChatSentSessionRequest'

const COPY = BOT_REQUEST_CARD_COPY
const PIECES: Record<keyof typeof COPY, (values?: BotCardCopyValues) => string> = {
  notSentTo: () => translate('components.native-chat.botRequest.notSentTo', COPY.notSentTo),
  ...sentRequestCopy,
  progress: (values) =>
    translate('components.native-chat.botRequest.progress', COPY.progress, values),
  paused: (values) => translate('components.native-chat.botRequest.paused', COPY.paused, values),
  botsOff: () => translate('components.native-chat.botRequest.botsOff', COPY.botsOff),
  couldNotTake: (values) =>
    translate('components.native-chat.botRequest.couldNotTake', COPY.couldNotTake, values)
}
const say: BotRequestCardSay = (id, values) => PIECES[id](values)

const NOT_READ: BotRequestCardReading = { outcome: null, answer: null, mailIds: [] }

/** Last readings by host and message, so a card scrolled back into view starts as it was left. */
const lastReadings = new BoundedMap<string, BotRequestCardReading>({
  maxEntries: 256,
  maxBytes: 4_000_000,
  sizeOf: (reading) => ((reading.answer?.length ?? 0) + (reading.progress?.length ?? 0)) * 2
})

/** Nothing to read for a request Orca refused to send. */
function useOutcome(
  bot: Bot,
  card: BotRequestCard,
  status: string,
  sentAt: number | null
): BotRequestCardReading {
  const { hostId, id: botId } = bot
  const { messageId, purpose } = card
  const readingKey = `${hostId}:${messageId}`
  const [kept] = useState(() => lastReadings.peek(readingKey) ?? NOT_READ)
  const [reading, setReading] = useState<BotRequestCardReading | null>(null)
  // An answer or a dropped request lands as that bot's chat changes, so each change rereads it.
  // Only this mount's own reading settles it: a kept one may be missing a later reply.
  const settled = reading !== null && reading.outcome !== null
  useEffect(() => {
    if (!messageId || !botRequestCardRereads(settled, sentAt, Date.now())) {
      return
    }
    let current = true
    let issued = 0
    let lastApplied = 0
    const read = (): void => {
      const readId = issued + 1
      issued = readId
      void callBotRpc({ hostId }, 'bots.request.outcome', { messageId })
        .then((result) => {
          // A later read can fail. Only a newer result already on screen supersedes this one.
          if (current && readId > lastApplied) {
            lastApplied = readId
            foldBotRequestMail(result.mailIds ?? [])
            lastReadings.set(readingKey, result)
            setReading(result)
          }
        })
        .catch(() => {})
    }
    // Progress changes the card even while the receiving bot stays busy on one turn.
    const stop =
      purpose === 'handoff' && !settled
        ? onBotsChanged(read, hostId, { botId, kinds: ['requests'] })
        : undefined
    read()
    return () => {
      current = false
      stop?.()
    }
  }, [
    hostId,
    botId,
    messageId,
    readingKey,
    purpose,
    settled,
    sentAt,
    status,
    bot.paused,
    bot.chatSessionId
  ])
  return reading ?? kept
}

export function NativeChatBotRequestCard({
  card,
  cardId,
  timestamp
}: {
  card: BotRequestCard
  /** The transcript item carrying the card, so its fold outlives the row. */
  cardId: string
  timestamp: number | null
}): React.JSX.Element {
  useUiLanguageRevision()
  const bot = useBots().find((entry) => entry.id === card.toBotId)
  // Asked of an agent on a computer paired to this chat's host: read from that host, not a bot's.
  if (card.client) {
    return (
      <NativeChatClientAskRequestCard
        card={card}
        client={card.client}
        cardId={cardId}
        timestamp={timestamp}
      />
    )
  }
  if (!bot) {
    return (
      <NativeChatEventRow
        icon={askedBotFace(undefined, card.toBotName)}
        badge={card.messageId ? null : 'failed'}
        timestamp={timestamp}
      >
        <span className="shrink-0">
          {say(card.messageId ? sentRequestHeading(card.purpose) : 'notSentTo')}
        </span>
        <span className={NATIVE_CHAT_INLINE_NAME} title={card.toBotName}>
          {card.toBotName}
        </span>
        <NativeChatRequestSubject subject={card.subject} />
      </NativeChatEventRow>
    )
  }
  return <KnownBotRequestCard bot={bot} card={card} cardId={cardId} timestamp={timestamp} />
}

function KnownBotRequestCard({
  bot,
  card,
  cardId,
  timestamp
}: {
  bot: Bot
  card: BotRequestCard
  cardId: string
  timestamp: number | null
}): React.JSX.Element {
  const t = useTranslate()
  const status = useWorktreeActivityStatus(folderWorkspaceKey(bot.folderWorkspaceId))
  const reading = useOutcome(bot, card, status, timestamp)
  // The chat the request went to, unless that is Home now; Home until it's known.
  const { chatId } = reading
  const openChat = () =>
    chatId && chatId !== bot.chatSessionId ? openBotSession(bot, chatId) : void openBotHomeTab(bot)
  const view = botRequestCardView(card, reading, status, say)
  const subject = view.sent ? card.subject : ''
  // Bot chats fold reply mail into this card; project chats already show the reply separately.
  const answer = view.dot === 'done' && reading.mailIds?.length ? view.answer : null
  const answered = answer && t('components.native-chat.botRequest.answered', 'answered')
  const line = useAnswerLine(answer) ?? view.progress ?? subject
  const state =
    view.dot === 'interrupted'
      ? t('components.native-chat.clientAsk.notAnswered', 'Not answered')
      : null
  const words = answered ? `${bot.name} ${answered}` : `${view.heading} ${bot.name}`
  return (
    <>
      {/* Mount before the first note and keep it outside the collapsible details. */}
      {view.sent && card.purpose === 'handoff' ? (
        <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">
          {view.progress ? `${bot.name} · ${view.progress}` : null}
        </span>
      ) : null}
      <NativeChatEventRow
        icon={askedBotFace(bot, bot.name)}
        badge={view.badge}
        label={[words, view.progress && subject, line, state].filter(Boolean).join(' · ')}
        timestamp={timestamp}
        disclosureKey={cardId ? `bot-request:${cardId}` : undefined}
        clampDetails={false}
        details={
          view.sent ? (
            view.progress ? (
              <>
                {subject ? <p className="text-chat-foreground-faint">{subject}</p> : null}
                <p className="whitespace-pre-wrap">{view.progress}</p>
              </>
            ) : (
              botRequestDetails(cardId, subject, view.answer)
            )
          ) : (
            <>
              <p>{view.line}</p>
              {card.subject ? <p className="text-chat-foreground-faint">{card.subject}</p> : null}
            </>
          )
        }
      >
        {answered ? null : <span className="shrink-0">{view.heading}</span>}
        {view.sent ? (
          <button
            type="button"
            onClick={openChat}
            title={bot.name}
            className={cn(
              NATIVE_CHAT_INLINE_NAME,
              'rounded-sm underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
            )}
          >
            {bot.name}
          </button>
        ) : (
          <span className={NATIVE_CHAT_INLINE_NAME} title={bot.name}>
            {bot.name}
          </span>
        )}
        {answered ? <span className="shrink-0">{answered}</span> : null}
        <NativeChatRequestSubject subject={line} />
        {state ? <span className="shrink-0">· {state}</span> : null}
      </NativeChatEventRow>
    </>
  )
}
