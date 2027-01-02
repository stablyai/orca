// The bot-request card for an ask to an agent on a computer paired to the chat's host: the same row,
// naming that computer, its state read from the chat's host as its mail lands.
import { useEffect, useState } from 'react'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import { onPeerMailReturned } from '@/lib/peer-mail-returned-window-event'
import { usePairedServerHosts } from '@/components/bots/hosts/use-paired-server-client-mentions'
import { useBotHostLabel } from '@/components/bots/hosts/use-bot-host-label'
import { useBots, useHostBots } from '@/lib/bot-catalog'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '#shared/execution-host/execution-host'
import { useHeldPairedServerAskState } from '@/components/bots/hosts/use-paired-server-asks'
import { useNativeChatVisualOwner } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import { askedBotFace, botRequestDetails, useAnswerLine } from './bot-request-answer-details'
import { foldBotRequestMail } from './bot-request-folded-mail'
import { clientAskCardTarget } from './client-ask-card-target'
import { NativeChatEventRow } from './messages/events/NativeChatEventRow'
import {
  NATIVE_CHAT_INLINE_NAME,
  NATIVE_CHAT_ROW_SHARE
} from './messages/events/native-chat-inline-chip'
import {
  botRequestCardRereads,
  type BotRequestCard,
  type BotRequestCardReading
} from '#shared/bots/requests/bot-request-card'
import { findAskedBot } from '#shared/bots/requests/asked-bot'
import { BoundedMap } from '#shared/collections/bounded-map'

const NOT_READ: BotRequestCardReading = { outcome: null, answer: null, mailIds: [] }
const lastReadings = new BoundedMap<string, BotRequestCardReading>({
  maxEntries: 256,
  maxBytes: 4_000_000,
  sizeOf: (reading) => (reading.answer?.length ?? 0) * 2
})

/** Read from the chat's host while it is still open; each bot change there may be its answer. */
function useClientAskReading(
  messageId: string | undefined,
  sentAt: number | null
): BotRequestCardReading {
  const target = useNativeChatVisualOwner()?.target ?? null
  const readingKey = `${target ? getRuntimeTargetHostId(target) : ''}:${messageId}`
  const kept = lastReadings.peek(readingKey) ?? NOT_READ
  const [reading, setReading] = useState<BotRequestCardReading | null>(null)
  const settled = reading !== null && reading.outcome !== null
  useEffect(() => {
    if (!target || !messageId || !botRequestCardRereads(settled, sentAt, Date.now())) {
      return
    }
    let live = true
    const read = () =>
      void callRuntimeRpc(target, 'bots.request.outcome', {
        messageId,
        onClient: true
      })
        .then((result) => {
          foldBotRequestMail(result.mailIds ?? [])
          if (live) {
            lastReadings.set(readingKey, result)
            setReading(result)
          }
        })
        .catch(() => {})
    read()
    const hostId = getRuntimeTargetHostId(target)
    // Its answer comes back as peer mail, also on a host with no bots to announce a change.
    const stops = [onBotsChanged(read, hostId), onPeerMailReturned(read, hostId)]
    return () => {
      live = false
      stops.forEach((stop) => stop())
    }
  }, [target, messageId, readingKey, settled, sentAt])
  return reading ?? kept
}

/** What the row says about the ask after its subject, and the activity its icon shows. */
function describeProgress({
  sent,
  reading,
  here,
  askState,
  t
}: {
  sent: boolean
  reading: BotRequestCardReading
  /** The asked agent's computer is one this app shows, so its own held asks are known. */
  here: boolean
  askState: ReturnType<typeof useHeldPairedServerAskState>
  t: Translate
}): { state: string | null; activity: 'failed' | 'done' | 'running' | null } {
  if (!sent) {
    return {
      state: t('components.native-chat.clientAsk.notConnected', 'Wasn’t connected'),
      activity: 'failed'
    }
  }
  if (reading.outcome === 'dropped') {
    return { state: t('components.native-chat.clientAsk.declined', 'Declined'), activity: 'failed' }
  }
  if (reading.outcome === 'unanswered') {
    return {
      state: t('components.native-chat.clientAsk.notAnswered', 'Not answered'),
      activity: null
    }
  }
  if (reading.outcome) {
    return { state: null, activity: null }
  }
  const allowedHere = here && askState === 'delivered'
  const activity = allowedHere ? 'done' : 'running'
  const undelivered = reading.outcome === null && reading !== NOT_READ && !reading.delivered
  if (!undelivered) {
    return { state: null, activity }
  }
  if (!here) {
    return {
      state: t('components.native-chat.clientAsk.waitingForApproval', 'Waiting for approval'),
      activity
    }
  }
  if (askState === 'held') {
    return {
      state: t('components.native-chat.clientAsk.waitingForYou', 'Waiting for you'),
      activity
    }
  }
  return {
    state: allowedHere ? t('components.native-chat.clientAsk.delivered', 'Delivered') : null,
    activity
  }
}

export function NativeChatClientAskRequestCard({
  card,
  client,
  cardId,
  timestamp
}: {
  card: BotRequestCard
  client: NonNullable<BotRequestCard['client']>
  cardId: string
  timestamp: number | null
}): React.JSX.Element {
  const t = useTranslate()
  const reading = useClientAskReading(card.messageId, timestamp)
  const chatTarget = useNativeChatVisualOwner()?.target ?? null
  const bots = useBots()
  const { hostId, name, sameComputer } = clientAskCardTarget({
    card,
    client,
    reading,
    reads: usePairedServerHosts(true),
    chatHostId: chatTarget ? getRuntimeTargetHostId(chatTarget) : null,
    bots
  })
  const bot = findAskedBot(
    card,
    useHostBots(hostId ?? toRuntimeExecutionHostId(client.installationId)),
    bots
  )
  const here = hostId !== null
  const hostLabel = useBotHostLabel(hostId ?? LOCAL_EXECUTION_HOST_ID)
  // Relative to the computer the asking chat runs on, not to the window showing it.
  const computer = sameComputer
    ? t('bots.groups.thisComputer', 'This computer')
    : hostLabel ||
      client.computer.trim() ||
      t('components.native-chat.clientAsk.pairedComputer', 'Paired computer')
  const sent = Boolean(card.messageId)
  const askState = useHeldPairedServerAskState(
    card.messageId,
    reading.outcome === null ? hostId : null
  )
  const heading = !sent
    ? t('components.native-chat.botRequest.notSentTo', 'Not sent to')
    : card.purpose === 'question'
      ? t('components.native-chat.botRequest.asked', 'Asked')
      : t('components.native-chat.botRequest.handedTo', 'Handed to')
  const { state, activity } = describeProgress({ sent, reading, here, askState, t })
  const answer = reading.outcome === 'answered' ? reading.answer : null
  const answered = answer && t('components.native-chat.botRequest.answered', 'answered')
  const line = useAnswerLine(answer) ?? card.subject
  const words = answered ? `${name} ${answered}` : `${heading} ${name}`
  return (
    <NativeChatEventRow
      icon={askedBotFace(bot, name)}
      badge={activity}
      label={[words, line, state].filter(Boolean).join(' · ')}
      timestamp={timestamp}
      disclosureKey={cardId ? `bot-request:${cardId}` : undefined}
      clampDetails={false}
      details={botRequestDetails(cardId, card.subject, reading.answer, computer)}
    >
      {answered ? null : <span className="shrink-0">{heading}</span>}
      <span className={NATIVE_CHAT_INLINE_NAME} title={name}>
        {name}
      </span>
      {answered ? <span className="shrink-0">{answered}</span> : null}
      {line ? (
        <span className={NATIVE_CHAT_ROW_SHARE} title={line}>
          · {line}
        </span>
      ) : null}
      {state ? <span className="shrink-0 text-chat-foreground-faint">· {state}</span> : null}
    </NativeChatEventRow>
  )
}
