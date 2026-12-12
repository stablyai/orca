// The row Orca leaves in the chat that asked or handed work to a bot: who it went
// to, how it stands and its answer, read from the host as that bot's row changes. One sent to an agent
// on a computer paired to the chat's host names that computer and rereads with the host's changes.
import { useEffect, useState } from 'react'
import { Pressable, Text } from 'react-native'
import { Send } from 'lucide-react-native'
import {
  botRequestCardView,
  sentRequestHeading
} from '../../../../../../src/shared/bots/bot-request-card-view'
import type { SentSessionRequest } from '../../../../../../src/shared/native-chat/transcript/events/sent-session-request'
import type {
  BotRequestCard,
  BotRequestCardReading
} from '../../../../../../src/shared/bots/bot-request-card'
import { useHostBotById, useHostBotStatus } from '../../../../bots/host-bot-store'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { pressedStyle, spacing, typography } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { subscribeSharedClientEvents } from '../../../../transport/connection/shared-client-events'
import {
  EVENT_GLYPH_SIZE,
  MobileNativeChatEventName,
  MobileNativeChatEventRow
} from '../messages/MobileNativeChatEventRow'
import { PREVIEW_MAX_SCALE, scaledType } from '../messages/mobile-native-chat-message-styles'
import { mobileBotRequestSay } from './mobile-bot-card-copy'
import { useMobileBotCardHost } from './mobile-bot-card-host'
import { botRequestOutcomeRead } from './mobile-bot-card-operations'
import { foldMobileBotRequestMail } from './mobile-bot-request-folded-mail'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'

const UNREAD: Pick<BotRequestCardReading, 'outcome' | 'answer' | 'chatId'> = {
  outcome: null,
  answer: null,
  chatId: null
}

/** The host's reading of a sent request; reread as the asked bot's row changes, until it's answered.
 *  `onClient`: asked of an agent on a paired computer, read from the host's record of the ask with each
 *  bot change and returned peer mail there, until it ends, as the desktop does. */
function useRequestReading(
  client: RpcClient | null,
  messageId: string | undefined,
  rereadKey: string,
  onClient = false
): Pick<BotRequestCardReading, 'outcome' | 'answer' | 'chatId'> {
  const [reading, setReading] = useState(UNREAD)
  const settled = onClient
    ? reading.outcome !== null
    : reading.outcome === 'answered' && reading.answer !== null
  useEffect(() => {
    if (settled || !messageId || !client) {
      return
    }
    let live = true
    const read = (): void =>
      void botRequestOutcomeRead
        .request(client, onClient ? { messageId, onClient } : { messageId })
        .then((response) => {
          const result = botRequestOutcomeRead.interpret(response)
          foldMobileBotRequestMail(result.mailIds ?? [])
          if (live) {
            setReading({
              outcome: result.outcome,
              answer: result.answer,
              chatId: result.chatId ?? null
            })
          }
        })
        // Unread, the card shows what it was sent with; the next change reads again.
        .catch(() => {})
    if (!onClient) {
      read()
      return () => {
        live = false
      }
    }
    // Its answer comes back as peer mail, also on a host with no bots to announce a change.
    const stop = subscribeSharedClientEvents(client, (event) => {
      if (
        event.type === 'ready' ||
        event.type === 'botsChanged' ||
        event.type === 'peerMailReturned'
      ) {
        read()
      }
    })
    return () => {
      live = false
      stop()
    }
  }, [client, messageId, rereadKey, settled, onClient])
  return reading
}

function SendIcon(): React.JSX.Element {
  const colors = useMobileColors()
  return <Send size={EVENT_GLYPH_SIZE} color={colors.textMuted} strokeWidth={2} />
}

const SEND_ICON = <SendIcon />

export function MobileSentSessionRequest({
  card,
  timestamp,
  fontScale
}: {
  card: SentSessionRequest
  timestamp: number | null
  fontScale: number
}): React.JSX.Element {
  const t = useMobileTranslation()
  const { recipient, subject, purpose } = card
  const heading = mobileBotRequestSay(t)(sentRequestHeading(purpose))
  return (
    <MobileNativeChatEventRow
      icon={SEND_ICON}
      label={[`${heading} ${recipient}`, subject].filter(Boolean).join(' · ')}
      timestamp={timestamp}
      fontScale={fontScale}
      preview={fontScale < PREVIEW_MAX_SCALE ? subject : null}
    >
      <MobileNativeChatEventName>{`${heading} ${recipient}`}</MobileNativeChatEventName>
    </MobileNativeChatEventRow>
  )
}

type RequestRowProps = {
  card: BotRequestCard
  cardId: string
  timestamp: number | null
  fontScale: number
}

/** A request to an agent on a computer paired to the chat's host: the same row, naming that computer,
 *  in the desktop's words for how it stands (NativeChatClientAskRequestCard). */
function ClientAskRequestRow({
  card,
  client,
  cardId,
  timestamp,
  fontScale
}: RequestRowProps & { client: NonNullable<BotRequestCard['client']> }): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const reading = useRequestReading(
    useMobileBotCardHost()?.client ?? null,
    card.messageId,
    '',
    true
  )
  const computer = client.computer || t('chat.botCards.request.pairedComputer', 'Paired computer')
  const view = botRequestCardView(card, reading, '', mobileBotRequestSay(t))
  const state = !view.sent
    ? t('chat.botCards.request.notConnected', 'Wasn’t connected')
    : reading.outcome === 'dropped'
      ? // A notice that it went unanswered shows as its details instead.
        view.answer
        ? null
        : t('chat.botCards.request.declined', 'Declined')
      : reading.outcome === null
        ? t('chat.botCards.request.waitingOn', 'Waiting for approval on {{computer}}', {
            computer
          })
        : null
  const text = scaledType(typography.bodySize, fontScale)
  return (
    <MobileNativeChatEventRow
      testID={`bot-request-card:${cardId}`}
      icon={SEND_ICON}
      badge={
        !view.sent || reading.outcome === 'dropped' ? 'failed' : reading.outcome ? null : 'running'
      }
      label={[`${view.heading} ${card.toBotName}`, card.subject, state].filter(Boolean).join(' · ')}
      timestamp={timestamp}
      disclosureKey={cardId ? `bot-request:${cardId}` : undefined}
      fontScale={fontScale}
      preview={
        fontScale < PREVIEW_MAX_SCALE
          ? [computer, card.subject, state].filter(Boolean).join(' · ')
          : state
      }
      details={
        view.answer ? (
          <Text selectable style={[styles.answer, text]}>
            {view.answer}
          </Text>
        ) : card.subject ? (
          <Text style={[styles.subject, text]}>{card.subject}</Text>
        ) : null
      }
    >
      <MobileNativeChatEventName>{`${view.heading} ${card.toBotName}`}</MobileNativeChatEventName>
    </MobileNativeChatEventRow>
  )
}

export function MobileBotRequestCard({
  fallback,
  ...props
}: RequestRowProps & {
  /** The host's line, for a bot this phone doesn't list. */
  fallback: string
}): React.JSX.Element {
  // The asked agent lives on the paired computer, never in this host's list.
  return props.card.client ? (
    <ClientAskRequestRow {...props} client={props.card.client} />
  ) : (
    <HostBotRequestRow {...props} fallback={fallback} />
  )
}

function HostBotRequestRow({
  card,
  cardId,
  timestamp,
  fallback,
  fontScale
}: RequestRowProps & { fallback: string }): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const host = useMobileBotCardHost()
  const bot = useHostBotById(card.toBotId)
  const status = useHostBotStatus(card.toBotId)
  const reading = useRequestReading(
    host?.client ?? null,
    card.messageId,
    `${status}:${bot?.paused}:${bot?.chatSessionId}`
  )
  if (!bot) {
    return (
      <MobileNativeChatEventRow
        icon={SEND_ICON}
        badge={card.messageId ? null : 'failed'}
        label={fallback}
        timestamp={timestamp}
        fontScale={fontScale}
      >
        {fallback}
      </MobileNativeChatEventRow>
    )
  }
  const view = botRequestCardView(card, reading, status ?? '', mobileBotRequestSay(t))
  const subject = view.sent ? card.subject : ''
  const answer = scaledType(typography.bodySize, fontScale)
  // The request's own chat when the host names one other than Home; else Home.
  const openChat = host
    ? () =>
        reading.chatId && reading.chatId !== bot.chatSessionId
          ? host.openBotChat(bot, reading.chatId)
          : host.openBotHome(bot)
    : null
  return (
    <MobileNativeChatEventRow
      testID={`bot-request-card:${cardId}`}
      icon={SEND_ICON}
      badge={view.badge}
      label={[`${view.heading} ${bot.name}`, subject].filter(Boolean).join(' · ')}
      timestamp={timestamp}
      disclosureKey={cardId ? `bot-request:${cardId}` : undefined}
      fontScale={fontScale}
      preview={fontScale < PREVIEW_MAX_SCALE ? subject : null}
      details={
        view.sent ? (
          view.answer || openChat ? (
            <>
              {view.answer ? (
                <Text selectable style={[styles.answer, answer]}>
                  {view.answer}
                </Text>
              ) : null}
              {openChat ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={openChat}
                  style={({ pressed }) => [styles.open, pressed && pressedStyle]}
                >
                  <Text style={[styles.openText, answer]}>
                    {t('chat.agentMessage.open', 'Open {{name}}', { name: bot.name })}
                  </Text>
                </Pressable>
              ) : null}
            </>
          ) : null
        ) : (
          <>
            <Text style={[styles.answer, answer]}>{view.line}</Text>
            {card.subject ? <Text style={[styles.subject, answer]}>{card.subject}</Text> : null}
          </>
        )
      }
    >
      <MobileNativeChatEventName>{`${view.heading} ${bot.name}`}</MobileNativeChatEventName>
    </MobileNativeChatEventRow>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  answer: { color: colors.textPrimary },
  subject: { color: colors.textMuted },
  open: { alignSelf: 'flex-start', paddingVertical: spacing.sm },
  openText: { color: colors.textPrimary, textDecorationLine: 'underline' }
}))
