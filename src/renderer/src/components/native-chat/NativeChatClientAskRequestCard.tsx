// The bot-request card for an ask to an agent on a computer paired to the chat's host: the same row,
// naming that computer, its state read from the chat's host as its mail lands.
import { useEffect, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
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
import { agentMessagePreviewLine } from '#shared/agent-session/view/messages/agent-message-preview-line'
import { useNativeChatVisualOwner } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import { answeredBotFace, botRequestDetails } from './bot-request-answer-details'
import { foldBotRequestMail } from './bot-request-folded-mail'
import { clientAskCardTarget } from './client-ask-card-target'
import { NativeChatEventRow } from './messages/events/NativeChatEventRow'
import { REQUEST_ICON } from './messages/events/NativeChatSentSessionRequest'
import {
  NATIVE_CHAT_INLINE_NAME,
  NATIVE_CHAT_ROW_SHARE
} from './messages/events/native-chat-inline-chip'
import {
  botRequestCardRereads,
  type BotRequestCard,
  type BotRequestCardReading
} from '#shared/bots/requests/bot-request-card'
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
  const { hostId, name, sameComputer } = clientAskCardTarget({
    card,
    client,
    reading,
    reads: usePairedServerHosts(true),
    chatHostId: chatTarget ? getRuntimeTargetHostId(chatTarget) : null,
    bots: useBots()
  })
  // A shared bot's card holds its name where others hold an id.
  const bot = useHostBots(hostId ?? toRuntimeExecutionHostId(client.installationId)).find(
    (entry) => entry.id === card.toBotId || entry.name === name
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
  const state = !sent
    ? t('components.native-chat.clientAsk.notConnected', 'Wasn’t connected')
    : reading.outcome === 'dropped'
      ? t('components.native-chat.clientAsk.declined', 'Declined')
      : reading.outcome === 'unanswered'
        ? t('components.native-chat.clientAsk.notAnswered', 'Not answered')
        : reading.outcome === null && reading !== NOT_READ && !reading.delivered
          ? here
            ? askState === 'held'
              ? t('components.native-chat.clientAsk.waitingForYou', 'Waiting for you')
              : askState === 'delivered'
                ? t('components.native-chat.clientAsk.delivered', 'Delivered')
                : null
            : t('components.native-chat.clientAsk.waitingForApproval', 'Waiting for approval')
          : null
  const badge =
    !sent || reading.outcome === 'dropped'
      ? 'failed'
      : reading.outcome
        ? null
        : here && askState === 'delivered'
          ? 'done'
          : 'running'
  const answer = reading.outcome === 'answered' ? reading.answer : null
  const answered = answer && t('components.native-chat.botRequest.answered', 'answered')
  const line = answer ? agentMessagePreviewLine(answer).line : card.subject
  const words = answered ? `${name} ${answered}` : `${heading} ${name}`
  return (
    <NativeChatEventRow
      icon={answered && bot ? answeredBotFace(bot) : REQUEST_ICON}
      badge={badge}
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
