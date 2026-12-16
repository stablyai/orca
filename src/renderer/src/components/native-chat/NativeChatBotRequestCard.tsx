// The row Orca leaves in the chat that asked or handed work to a bot: who it went
// to, which kind, and its answer or why it wasn't sent, read from Orca's record as that bot's chat changes.
import { cn } from '@/lib/class-names'
import { callBotRpc } from '@/lib/bot-hosts'
import { useEffect, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { openBotHomeTab, useCardBot } from '@/lib/bot-catalog'
import { openBotSession } from '../bots/bot-session-open'
import { useWorktreeActivityStatus } from '@/components/sidebar/workspace-card/activity/use-worktree-activity-status'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { Bot } from '../../../../shared/bot-types'
import {
  botRequestCardRereads,
  type BotRequestCard,
  type BotRequestCardReading
} from '../../../../shared/bots/bot-request-card'
import { foldBotRequestMail } from './bot-request-folded-mail'
import {
  BOT_REQUEST_CARD_COPY,
  botRequestCardView,
  type BotRequestCardSay
} from '../../../../shared/bots/bot-request-card-view'
import type { BotCardCopyValues } from '../../../../shared/native-chat/bot-cards/bot-card-copy'
import { NativeChatEventRow } from './messages/events/NativeChatEventRow'
import { useNativeChatClippedLine } from './queue/use-native-chat-clipped-line'
import { NativeChatClientAskRequestCard } from './NativeChatClientAskRequestCard'
import {
  NATIVE_CHAT_INLINE_NAME,
  NATIVE_CHAT_ROW_SHARE
} from './messages/events/native-chat-inline-chip'
import { REQUEST_ICON, sentRequestCopy } from './messages/events/NativeChatSentSessionRequest'

const COPY = BOT_REQUEST_CARD_COPY
const REQUEST_NAME = cn(NATIVE_CHAT_INLINE_NAME, '@max-[20em]/event-row:flex-auto')

function useRequestCopy(): BotRequestCardSay {
  const t = useTranslate()
  const pieces: Record<keyof typeof COPY, (values?: BotCardCopyValues) => string> = {
    notSentTo: () => t('components.native-chat.botRequest.notSentTo', COPY.notSentTo),
    ...sentRequestCopy,
    paused: (values) => t('components.native-chat.botRequest.paused', COPY.paused, values),
    botsOff: () => t('components.native-chat.botRequest.botsOff', COPY.botsOff),
    couldNotTake: (values) =>
      t('components.native-chat.botRequest.couldNotTake', COPY.couldNotTake, values)
  }
  return (id, values) => pieces[id](values)
}

/** Nothing to read for a request Orca refused to send. */
function useOutcome(
  bot: Bot,
  messageId: string | undefined,
  status: string,
  sentAt: number | null
): BotRequestCardReading {
  const [reading, setReading] = useState<BotRequestCardReading>({
    outcome: null,
    answer: null,
    mailIds: []
  })
  const { hostId } = bot
  // An answer or a dropped request lands as that bot's chat changes, so each change rereads it.
  const settled = reading.outcome !== null
  useEffect(() => {
    if (!messageId || !botRequestCardRereads(settled, sentAt, Date.now())) {
      return
    }
    let live = true
    void callBotRpc<BotRequestCardReading>({ hostId }, 'bots.request.outcome', {
      messageId
    })
      .then((result) => {
        foldBotRequestMail(result.mailIds ?? [])
        if (live) {
          setReading(result)
        }
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [hostId, messageId, settled, sentAt, status, bot.paused, bot.chatSessionId])
  return reading
}

export function NativeChatBotRequestCard({
  card,
  cardId,
  timestamp,
  fallback
}: {
  card: BotRequestCard
  /** The transcript item carrying the card, so its fold outlives the row. */
  cardId: string
  timestamp: number | null
  /** The host's line, for a bot this window doesn't list. */
  fallback: string
}): React.JSX.Element {
  const { bot } = useCardBot(card.toBotId)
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
        icon={REQUEST_ICON}
        badge={card.messageId ? null : 'failed'}
        timestamp={timestamp}
      >
        {fallback}
      </NativeChatEventRow>
    )
  }
  return (
    <KnownBotRequestCard
      key={`${bot.hostId}:${bot.id}:${card.messageId}`}
      bot={bot}
      card={card}
      cardId={cardId}
      timestamp={timestamp}
    />
  )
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
  const status = useWorktreeActivityStatus(folderWorkspaceKey(bot.folderWorkspaceId))
  const reading = useOutcome(bot, card.messageId, status, timestamp)
  // The chat the request went to, unless that is Home now; Home until it's known.
  const { chatId } = reading
  const openChat = () =>
    chatId && chatId !== bot.chatSessionId ? openBotSession(bot, chatId) : void openBotHomeTab(bot)
  const say = useRequestCopy()
  const view = botRequestCardView(card, reading, status, say)
  const subject = view.sent ? card.subject : ''
  const [clipped, measureSubject] = useNativeChatClippedLine(false, 'multiline')
  const [holdSubject, setHoldSubject] = useState(false)
  const detail = view.sent ? view.answer : view.line
  const fullSubject = !view.sent || clipped || holdSubject ? card.subject : ''
  const row = (
    <NativeChatEventRow
      icon={REQUEST_ICON}
      badge={view.badge}
      label={[`${view.heading} ${bot.name}`, view.line].filter(Boolean).join(' · ')}
      timestamp={timestamp}
      alwaysShowChevron
      disclosureKey={cardId ? `bot-request:${cardId}` : undefined}
      details={
        detail || fullSubject ? (
          <>
            {detail ? <p className="whitespace-pre-wrap">{detail}</p> : null}
            {fullSubject ? (
              <p className={detail ? 'text-chat-foreground-faint' : undefined}>{fullSubject}</p>
            ) : null}
          </>
        ) : null
      }
    >
      <span className="flex min-w-0 grow items-center gap-x-1 @max-[20em]/event-row:flex-wrap @max-[20em]/event-row:py-1 @max-[20em]/event-row:text-xs @max-[20em]/event-row:leading-5">
        <span className="max-w-full shrink-0 @max-[20em]/event-row:whitespace-normal @max-[20em]/event-row:[overflow-wrap:anywhere]">
          {view.heading}
        </span>
        {view.sent ? (
          <button
            type="button"
            onClick={openChat}
            title={bot.name}
            className={cn(
              REQUEST_NAME,
              'rounded-sm underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring'
            )}
          >
            {bot.name}
          </button>
        ) : (
          <span className={REQUEST_NAME} title={bot.name}>
            {bot.name}
          </span>
        )}
        {subject ? (
          <span
            ref={measureSubject}
            className={cn(
              NATIVE_CHAT_ROW_SHARE,
              '@max-[20em]/event-row:line-clamp-2 @max-[20em]/event-row:max-w-full @max-[20em]/event-row:basis-full @max-[20em]/event-row:whitespace-normal @max-[20em]/event-row:[overflow-wrap:anywhere]'
            )}
            title={subject}
          >
            <span aria-hidden className="@max-[20em]/event-row:hidden">
              ·{' '}
            </span>
            {subject}
          </span>
        ) : null}
      </span>
    </NativeChatEventRow>
  )
  // Widening the pane can reveal the entire subject. Keep the focused disclosure until focus leaves.
  return (
    <div
      className="contents"
      onFocus={clipped ? () => setHoldSubject(true) : undefined}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setHoldSubject(false)
        }
      }}
    >
      {row}
    </div>
  )
}
