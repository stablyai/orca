// The row Orca leaves in the chat that asked or handed work to a bot: who it went
// to, which kind, and its answer or why it wasn't sent, read from Orca's record as that bot's chat changes.
import { cn } from '@/lib/class-names'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { openBotHomeTab, useBots } from '@/lib/bot-catalog'
import { openBotSession } from '../bots/bot-session-open'
import type { Bot } from '../../../../shared/bot-types'
import type { BotRequestCard } from '../../../../shared/bots/bot-request-card'
import { BotAvatar } from '../bots/BotAvatar'
import { NativeChatEventRow } from './messages/events/NativeChatEventRow'
import { NativeChatClientAskRequestCard } from './NativeChatClientAskRequestCard'
import { NATIVE_CHAT_INLINE_NAME } from './messages/events/native-chat-inline-chip'
import {
  NativeChatRequestSubject,
  REQUEST_ICON
} from './messages/events/NativeChatSentSessionRequest'
import { TRACKED_BADGE, trackedRequestState, useBotRequestView } from './use-bot-request-view'

export function NativeChatBotRequestCard({
  card,
  cardId,
  timestamp,
  fallback,
  tracked = false
}: {
  card: BotRequestCard
  /** The transcript item carrying the card, so its fold outlives the row. */
  cardId: string
  timestamp: number | null
  /** The host's line, for a bot this window doesn't list. */
  fallback: string
  /** A row of its turn's handoff tracker, which already says what kind it was. */
  tracked?: boolean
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
      bot={bot}
      card={card}
      cardId={cardId}
      timestamp={timestamp}
      tracked={tracked}
    />
  )
}

function KnownBotRequestCard({
  bot,
  card,
  cardId,
  timestamp,
  tracked
}: {
  bot: Bot
  card: BotRequestCard
  cardId: string
  timestamp: number | null
  tracked: boolean
}): React.JSX.Element {
  const { reading, view } = useBotRequestView(bot, card, timestamp)
  // The chat the request went to, unless that is Home now; Home until it's known.
  const { chatId } = reading
  const openChat = () =>
    chatId && chatId !== bot.chatSessionId ? openBotSession(bot, chatId) : void openBotHomeTab(bot)
  const subject = view.sent ? card.subject : ''
  const dot = tracked ? view.trackedDot : null
  // The row voices a running or failed mark itself, not a wait for permission or done.
  const state = dot === 'permission' || dot === 'done' ? trackedRequestState(dot, bot.name) : null
  const details = view.sent ? (
    view.answer ? (
      <p className="whitespace-pre-wrap">{view.answer}</p>
    ) : null
  ) : (
    <>
      <p>{view.line}</p>
      {card.subject ? <p className="text-chat-foreground-faint">{card.subject}</p> : null}
    </>
  )
  return (
    <NativeChatEventRow
      icon={tracked ? <BotAvatar bot={bot} className="size-3.5 rounded-[4px]" /> : REQUEST_ICON}
      badge={dot ? TRACKED_BADGE[dot] : view.badge}
      label={[`${view.heading} ${bot.name}`, subject, state].filter(Boolean).join(' · ')}
      timestamp={timestamp}
      disclosureKey={cardId ? `bot-request:${cardId}` : undefined}
      details={details}
    >
      {tracked ? null : <span className="shrink-0">{view.heading}</span>}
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
      <NativeChatRequestSubject subject={subject} />
      {/* With nothing to open, no button carries the label, so the row says it in its own text. */}
      {state && !details ? <span className="sr-only">{`, ${state}`}</span> : null}
    </NativeChatEventRow>
  )
}
