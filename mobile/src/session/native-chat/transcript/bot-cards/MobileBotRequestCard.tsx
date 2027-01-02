// The row Orca leaves in the chat that asked or handed work to a bot: read like that bot's message, with
// its face, what was asked and its answer's first line, reread from the host as that bot's row changes.
// One that didn't go is a status card. One sent to an agent on a computer paired to the chat's host
// names that computer and rereads with the host's changes.
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Text } from 'react-native'
import { Send } from 'lucide-react-native'
import {
  botRequestCardView,
  sentRequestHeading,
  type BotRequestCardView
} from '#shared/bots/requests/bot-request-card-view'
import type { SentSessionRequest } from '#shared/native-chat/transcript/events/sent-session-request'
import {
  botRequestCardRereads,
  type BotRequestCard,
  type BotRequestCardReading
} from '#shared/bots/requests/bot-request-card'
import { botChangeConcerns, readBotChangeScope } from '#shared/bots/core/bot-change-scope'
import type { PhoneBot } from '../../../../bots/core/host-bots-operations'
import { mobileBotAvatarSource } from '../../../../bots/host-bot-row-facts'
import { useHostBotStatus } from '../../../../bots/core/host-bot-store'
import { MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY } from '#shared/remote-runtime/relay/mobile-desktop-relay-contract'
import { useRouteCapability } from '../../../../worktree/execution-hosts/use-route-capability'
import { useAskedBot } from '../../../../bots/hosts/use-asked-bot'
import { useHostBotOnHost } from '../../../../bots/hosts/use-host-bot-on-host'
import { MobileBotAvatar } from '../../../../bots/avatars/MobileBotAvatar'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { typography } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { subscribeSharedClientEvents } from '../../../../transport/connection/shared-client-events'
import { useMobileNativeChatMessageTimeLabel } from '../messages/MobileNativeChatMessageTime'
import { scaledType } from '../messages/mobile-native-chat-message-styles'
import {
  MobileNativeChatDetailsSheet,
  MobileNativeChatSheetButton,
  useMobileNativeChatDetailsSheet,
  type MobileNativeChatSheetClose
} from '../kit/MobileNativeChatDetailsSheet'
import { answerPreviewLine } from '#shared/agent-session/view/messages/agent-message-preview-line'
import {
  MobileNativeChatNotificationRow,
  NOTIFICATION_MARK
} from '../kit/MobileNativeChatNotificationRow'
import { MobileNativeChatEventIcon } from '../messages/MobileNativeChatEventRow'
import { mobileBotRequestSay } from './mobile-bot-card-copy'
import { useMobileBotCardHost } from './mobile-bot-card-host'
import { botRequestOutcomeRead } from './mobile-bot-card-operations'
import { foldMobileBotRequestMail } from './mobile-bot-request-folded-mail'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'

type RequestReading = Pick<
  BotRequestCardReading,
  'outcome' | 'answer' | 'progress' | 'chatId' | 'delivered'
>
const UNREAD: RequestReading = {
  outcome: null,
  answer: null,
  chatId: null
}

/** The host's reading of a sent request; reread as the asked bot's row changes, until it's answered.
 *  `onClient`: asked of an agent on a paired computer, read from the host's record of the ask with each
 *  bot change and returned peer mail there, until no answer can follow, as the desktop does. */
function useRequestReading(
  client: RpcClient | null,
  card: BotRequestCard,
  rereadKey: string,
  sentAt: number | null = null
): RequestReading {
  const { messageId } = card
  const onClient = Boolean(card.client)
  const [reading, setReading] = useState(UNREAD)
  const handoffBot =
    !onClient && card.purpose === 'handoff' && reading.outcome === null ? card.toBotId : null
  const settled = onClient
    ? reading.outcome !== null
    : reading.outcome === 'answered' && reading.answer !== null
  useEffect(() => {
    const ended = onClient ? !botRequestCardRereads(settled, sentAt, Date.now()) : settled
    if (ended || !messageId || !client) {
      return
    }
    let current = true
    let issued = 0
    let lastApplied = 0
    const read = (): void => {
      const readId = issued + 1
      issued = readId
      void botRequestOutcomeRead
        .request(client, onClient ? { messageId, onClient } : { messageId })
        .then((response) => {
          const result = botRequestOutcomeRead.interpret(response)
          // A later read can fail. Only a newer result already on screen supersedes this one.
          if (current && readId > lastApplied) {
            lastApplied = readId
            foldMobileBotRequestMail(result.mailIds ?? [])
            setReading({
              outcome: result.outcome,
              answer: result.answer,
              progress: result.progress,
              chatId: result.chatId ?? null,
              delivered: result.delivered
            })
          }
        })
        // Unread, the card shows what it was sent with; the next change reads again.
        .catch(() => {})
    }
    if (!onClient && !handoffBot) {
      read()
      return () => {
        current = false
      }
    }
    // A paired answer comes back as peer mail. Local progress changes only the handoff card.
    const stop = subscribeSharedClientEvents(client, (event) => {
      if (
        event.type === 'ready' ||
        (onClient && event.type === 'peerMailReturned') ||
        (event.type === 'botsChanged' &&
          (onClient ||
            (handoffBot &&
              botChangeConcerns(readBotChangeScope(event), {
                botId: handoffBot,
                kinds: ['requests']
              }))))
      ) {
        read()
      }
    })
    return () => {
      current = false
      stop()
    }
  }, [client, messageId, rereadKey, settled, sentAt, onClient, handoffBot])
  return reading
}

/** Read once per answer, however often its card redraws. */
function useAnswerLine(answer: string | null): string | null {
  return useMemo(() => answer && answerPreviewLine(answer), [answer])
}

function SendGlyph(): React.JSX.Element {
  const colors = useMobileColors()
  return <Send size={NOTIFICATION_MARK - 2} color={colors.textMuted} strokeWidth={2} />
}

/** The asked bot's picture; its letter when the phone doesn't list it. */
function AskedBotFace({
  bot,
  name
}: {
  bot: PhoneBot | null | undefined
  name: string
}): React.JSX.Element {
  return (
    <MobileBotAvatar
      avatar={mobileBotAvatarSource(bot ?? { name, avatar: null })}
      size={NOTIFICATION_MARK}
    />
  )
}

type RequestFace = {
  leading: ReactNode
  badge?: BotRequestCardView['badge']
  title: string
  preview: string | null
  /** How it stands, at the line's end, where a long name can't push it out. */
  state?: string | null
  announceProgress?: boolean
  /** Spoken alongside the row when it isn't already the preview (e.g. the question once answered). */
  subject?: string | null
  /** Didn't go, and why. */
  failure?: string | null
  timestamp: number | null
  sheetTitle: string
  sheetSubtitle?: string
  details?: ReactNode | ((close: MobileNativeChatSheetClose) => ReactNode)
  fontScale: number
  testID?: string
}

/** A request on one line, with why when it didn't go; it opens its details. */
function MobileBotRequestFace({
  leading,
  badge,
  title,
  preview,
  state,
  announceProgress,
  subject,
  failure,
  timestamp,
  sheetTitle,
  sheetSubtitle,
  details,
  fontScale,
  testID
}: RequestFace): React.JSX.Element {
  const failed = failure !== undefined && failure !== null
  const sheet = useMobileNativeChatDetailsSheet()
  const time = useMobileNativeChatMessageTimeLabel(timestamp, true)
  const opens = details !== undefined && details !== null
  const trimmedSubject = subject?.trim() || null
  const spokenSubject = trimmedSubject && trimmedSubject !== preview ? trimmedSubject : null
  const words = [title, spokenSubject, preview, state, time?.full]
  const accessibilityLabel = words.filter(Boolean).join(', ')
  return (
    <>
      <MobileNativeChatNotificationRow
        leading={
          <MobileNativeChatEventIcon badge={failed ? 'failed' : badge}>
            {leading}
          </MobileNativeChatEventIcon>
        }
        title={title}
        preview={failed ? failure : preview}
        trailing={failed ? null : state}
        onPress={opens ? sheet.show : undefined}
        accessibilityLabel={failed ? undefined : accessibilityLabel}
        accessibilityLiveRegion={announceProgress ? 'polite' : undefined}
        fontScale={fontScale}
        testID={testID}
      />
      {opens ? (
        <MobileNativeChatDetailsSheet
          sheet={sheet}
          title={sheetTitle}
          subtitle={[sheetSubtitle, time?.short].filter(Boolean).join(' · ')}
        >
          {typeof details === 'function' ? details(sheet.close) : details}
        </MobileNativeChatDetailsSheet>
      ) : null}
    </>
  )
}

const SEND_GLYPH = <SendGlyph />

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
  const styles = useThemedStyles(stylesSheet)
  const { recipient, purpose } = card
  const subject = card.subject.trim()
  const heading = mobileBotRequestSay(t)(sentRequestHeading(purpose))
  return (
    <MobileBotRequestFace
      leading={SEND_GLYPH}
      title={`${heading} ${recipient}`}
      preview={subject || null}
      subject={subject}
      timestamp={timestamp}
      sheetTitle={`${heading} ${recipient}`}
      fontScale={fontScale}
      details={
        subject ? (
          <Text selectable style={[styles.answer, scaledType(typography.bodySize, fontScale)]}>
            {subject}
          </Text>
        ) : null
      }
    />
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
  const host = useMobileBotCardHost()
  const reading = useRequestReading(host?.client ?? null, card, '', timestamp)
  // Only the paired computer's own chats name its hosts as the phone does.
  const relays = useRouteCapability(MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY) && !host?.executionHost
  const bot = useAskedBot(
    host?.pairedHostId ?? '',
    relays ? (host?.client ?? null) : null,
    client.installationId,
    card
  )
  const computer = client.computer || t('chat.botCards.request.pairedComputer', 'Paired computer')
  const view = botRequestCardView(card, reading, '', mobileBotRequestSay(t))
  // A notice that it went unanswered shows as its details instead of Declined.
  const failure = !view.sent
    ? t('chat.botCards.request.notConnected', 'Wasn’t connected')
    : reading.outcome === 'dropped' && !view.answer
      ? t('chat.botCards.request.declined', 'Declined')
      : null
  const waiting = reading.outcome === null
  const answer = reading.outcome === 'answered' ? view.answer : null
  const answerLine = useAnswerLine(answer)
  const stands = waiting
    ? t('chat.botCards.request.waiting', 'Waiting for an answer')
    : reading.outcome === 'dropped'
      ? t('chat.botCards.request.declined', 'Declined')
      : t('components.native-chat.steer.notAnswered', 'Not answered')
  const subject = card.subject.trim()
  const text = scaledType(typography.bodySize, fontScale)
  return (
    <MobileBotRequestFace
      testID={`bot-request-card:${cardId}`}
      leading={<AskedBotFace bot={bot} name={card.toBotName} />}
      badge={reading.outcome === 'dropped' ? 'failed' : view.badge}
      title={
        answer
          ? `${card.toBotName} ${t('components.native-chat.botRequest.answered', 'answered')}`
          : `${view.heading} ${card.toBotName}`
      }
      preview={answerLine ?? (subject || null)}
      state={answer ? null : stands}
      subject={subject}
      failure={failure}
      timestamp={timestamp}
      sheetTitle={`${view.heading} ${card.toBotName}`}
      sheetSubtitle={
        waiting && reading !== UNREAD && !reading.delivered
          ? t('chat.botCards.request.waitingOn', 'Waiting for approval on {{computer}}', {
              computer
            })
          : computer
      }
      fontScale={fontScale}
      details={
        view.answer || subject || failure ? (
          <>
            {/* In full: a long name can push it out of the row. */}
            {failure ? <Text style={[styles.answer, text]}>{failure}</Text> : null}
            {subject ? (
              <Text
                selectable
                style={[view.answer || failure ? styles.subject : styles.answer, text]}
              >
                {subject}
              </Text>
            ) : null}
            {view.answer ? (
              <Text selectable style={[styles.answer, text]}>
                {view.answer}
              </Text>
            ) : null}
          </>
        ) : null
      }
    />
  )
}

export function MobileBotRequestCard(props: RequestRowProps): React.JSX.Element {
  // The asked agent lives on the paired computer, never in this host's list.
  return props.card.client ? (
    <ClientAskRequestRow {...props} client={props.card.client} />
  ) : (
    <HostBotRequestRow {...props} />
  )
}

function sameRequestBot(a: PhoneBot, b: PhoneBot): boolean {
  return (
    a.name === b.name &&
    a.folderWorkspaceId === b.folderWorkspaceId &&
    a.avatar === b.avatar &&
    a.avatarColor === b.avatarColor &&
    a.avatarOutfit === b.avatarOutfit &&
    a.paused === b.paused &&
    a.chatSessionId === b.chatSessionId
  )
}

function HostBotRequestRow({
  card,
  cardId,
  timestamp,
  fontScale
}: RequestRowProps): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const host = useMobileBotCardHost()
  // This chat's own host only: another computer can list a bot under the same id.
  const hostKey = host?.hostKey ?? null
  const bot = useHostBotOnHost(hostKey, card.toBotId, sameRequestBot)
  const status = useHostBotStatus(hostKey, card.toBotId)
  const reading = useRequestReading(
    host?.client ?? null,
    card,
    `${status}:${bot?.paused}:${bot?.chatSessionId}`
  )
  const view = botRequestCardView(card, reading, status ?? '', mobileBotRequestSay(t))
  const answerLine = useAnswerLine(view.answer)
  const detail = view.answer ?? view.progress
  const name = bot?.name ?? card.toBotName
  const text = scaledType(typography.bodySize, fontScale)
  // The request's own chat when the host names one other than Home; else Home.
  const openChat =
    host && bot
      ? () =>
          reading.chatId && reading.chatId !== bot.chatSessionId
            ? host.openBotChat(bot, reading.chatId)
            : host.openBotHome(bot)
      : null
  const waiting = view.sent && !view.answer && reading.outcome === null
  const stands = waiting
    ? t('chat.botCards.request.waiting', 'Waiting for an answer')
    : view.dot === 'interrupted'
      ? t('components.native-chat.steer.notAnswered', 'Not answered')
      : null
  const subject = card.subject.trim()
  return (
    <MobileBotRequestFace
      testID={`bot-request-card:${cardId}`}
      leading={<AskedBotFace bot={bot} name={name} />}
      badge={view.badge}
      title={
        view.answer
          ? `${name} ${t('components.native-chat.botRequest.answered', 'answered')}`
          : `${view.heading} ${name}`
      }
      preview={answerLine ?? view.progress ?? (subject || null)}
      announceProgress={waiting && card.purpose === 'handoff'}
      state={detail ? null : stands}
      subject={subject}
      failure={view.sent ? null : view.line.replace(/\.$/, '')}
      timestamp={timestamp}
      sheetTitle={`${view.heading} ${name}`}
      fontScale={fontScale}
      details={
        view.sent ? (
          detail || openChat || subject ? (
            (close: MobileNativeChatSheetClose) => (
              <>
                {subject ? (
                  <Text selectable style={[detail ? styles.subject : styles.answer, text]}>
                    {subject}
                  </Text>
                ) : null}
                {detail ? (
                  <Text selectable style={[styles.answer, text]}>
                    {detail}
                  </Text>
                ) : null}
                {openChat ? (
                  <MobileNativeChatSheetButton
                    label={t('chat.agentMessage.open', 'Open {{name}}', { name })}
                    onPress={() => close(openChat)}
                  />
                ) : null}
              </>
            )
          ) : null
        ) : (
          <>
            <Text style={[styles.answer, text]}>{view.line}</Text>
            {subject ? <Text style={[styles.subject, text]}>{subject}</Text> : null}
          </>
        )
      }
    />
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  answer: { color: colors.textPrimary },
  subject: { color: colors.textMuted }
}))
