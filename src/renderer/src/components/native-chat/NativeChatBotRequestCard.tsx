// The row Orca leaves in the chat that asked or handed work to a bot: who it went
// to, which kind, and its answer or why it wasn't sent, read from Orca's record as that bot's chat changes.
import { cn } from '@/lib/class-names'
import { callBotRpc } from '@/lib/bot-hosts'
import { useEffect, useState } from 'react'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { translate } from '@/i18n/i18n'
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
import { NativeChatMarkdown } from './markdown/NativeChatMarkdown'
import { NativeChatCodeBlock } from './markdown/code/NativeChatCodeBlock'
import {
  BOT_REQUEST_CARD_COPY,
  botRequestCardView,
  type BotRequestCardSay
} from '#shared/bots/requests/bot-request-card-view'
import type { BotCardCopyValues } from '#shared/native-chat/bot-cards/bot-card-copy'
import { NativeChatEventRow } from './messages/events/NativeChatEventRow'
import { NativeChatClientAskRequestCard } from './NativeChatClientAskRequestCard'
import { NATIVE_CHAT_INLINE_NAME } from './messages/events/native-chat-inline-chip'
import {
  NativeChatRequestSubject,
  REQUEST_ICON,
  sentRequestCopy
} from './messages/events/NativeChatSentSessionRequest'

const COPY = BOT_REQUEST_CARD_COPY
const PIECES: Record<keyof typeof COPY, (values?: BotCardCopyValues) => string> = {
  notSentTo: () => translate('components.native-chat.botRequest.notSentTo', COPY.notSentTo),
  ...sentRequestCopy,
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
  sizeOf: (reading) => (reading.answer?.length ?? 0) * 2
})

/** Well past the lines a cut answer shows, and cheap to parse as each card mounts. */
const ANSWER_PREVIEW_MAX_CHARS = 1_000

function answerPreview(answer: string): string | null {
  if (answer.length <= ANSWER_PREVIEW_MAX_CHARS) {
    return null
  }
  const lineBreak = answer.lastIndexOf('\n', ANSWER_PREVIEW_MAX_CHARS)
  // An early break before one long paragraph would leave the cut box nearly empty.
  return answer.slice(
    0,
    lineBreak > ANSWER_PREVIEW_MAX_CHARS / 2 ? lineBreak : ANSWER_PREVIEW_MAX_CHARS
  )
}

/** Nothing to read for a request Orca refused to send. */
function useOutcome(
  bot: Bot,
  messageId: string | undefined,
  status: string,
  sentAt: number | null
): BotRequestCardReading {
  const { hostId } = bot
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
    let live = true
    void callBotRpc({ hostId }, 'bots.request.outcome', {
      messageId
    })
      .then((result) => {
        foldBotRequestMail(result.mailIds ?? [])
        if (live) {
          lastReadings.set(readingKey, result)
          setReading(result)
        }
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [hostId, messageId, readingKey, settled, sentAt, status, bot.paused, bot.chatSessionId])
  return reading ?? kept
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
  const status = useWorktreeActivityStatus(folderWorkspaceKey(bot.folderWorkspaceId))
  const reading = useOutcome(bot, card.messageId, status, timestamp)
  // The chat the request went to, unless that is Home now; Home until it's known.
  const { chatId } = reading
  const openChat = () =>
    chatId && chatId !== bot.chatSessionId ? openBotSession(bot, chatId) : void openBotHomeTab(bot)
  const view = botRequestCardView(card, reading, status, say)
  const subject = view.sent ? card.subject : ''
  // Bot chats fold reply mail into this card; project chats already show the reply separately.
  const showAnswer = view.answer !== null && (reading.mailIds?.length ?? 0) > 0
  const preview = view.sent && view.answer ? answerPreview(view.answer) : null
  // A preview may end mid-block, so it draws as text still arriving, with no button to copy cut code.
  const answerMarkdown = (content: string, streaming = false) => (
    <NativeChatMarkdown
      rowKey={cardId}
      content={content}
      streaming={streaming}
      variant="document"
      className="text-sm [&>:first-child]:mt-0 [&>:last-child]:mb-0"
      renderCodeBlock={streaming ? undefined : NativeChatCodeBlock}
    />
  )
  return (
    <NativeChatEventRow
      icon={REQUEST_ICON}
      badge={view.badge}
      label={[`${view.heading} ${bot.name}`, subject].filter(Boolean).join(' · ')}
      timestamp={timestamp}
      disclosureKey={cardId ? `bot-request:${cardId}` : undefined}
      defaultOpen={showAnswer}
      detailsPreview={preview === null ? undefined : answerMarkdown(preview, true)}
      details={
        view.sent ? (
          view.answer ? (
            answerMarkdown(view.answer)
          ) : null
        ) : (
          <>
            <p>{view.line}</p>
            {card.subject ? <p className="text-chat-foreground-faint">{card.subject}</p> : null}
          </>
        )
      }
    >
      <span className="shrink-0">{view.heading}</span>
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
    </NativeChatEventRow>
  )
}
