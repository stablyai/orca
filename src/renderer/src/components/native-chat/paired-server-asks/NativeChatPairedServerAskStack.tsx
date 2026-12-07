import { Server } from 'lucide-react'
import { Trans } from 'react-i18next'
import { i18n } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { usePairedServerAsks } from '@/components/bots/use-paired-server-asks'
import { NativeChatApprovalCard } from '../prompts/NativeChatApprovalCard'
import {
  usePairedServerAskDecisions,
  type PairedServerAskDecision
} from './use-paired-server-ask-decisions'
import { NativeChatPromptPill } from '../composer/editor/NativeChatPromptPill'
import type { Bot } from '../../../../../shared/bot-types'
import type { PairedServerAskCard } from '../../../../../shared/rpc-contract/paired-server-asks-params'

type Decision = PairedServerAskDecision
const DECISIONS: readonly string[] = ['allow', 'not_now', 'once', 'always', 'deny']
const isDecision = (value: string): value is Decision => DECISIONS.includes(value)

/** A paired server's agents waiting to message agents here, pinned above the agent's Home chat composer:
 *  one prompt per server, with nothing the server wrote. */
export function NativeChatPairedServerAskStack({
  bot,
  sessionId,
  uncapped
}: {
  bot: Bot | null
  sessionId: string
  /** The caller caps and scrolls the stack along with what it keeps below it. */
  uncapped?: boolean
}): React.JSX.Element | null {
  const home = bot !== null && bot.chatSessionId === sessionId
  const cards = usePairedServerAsks(home ? bot : null)
  if (!home || cards.length === 0) {
    return null
  }
  return <PairedServerAskCards bot={bot} cards={cards} uncapped={uncapped} />
}

function PairedServerAskCards({
  bot,
  cards,
  uncapped
}: {
  bot: Bot
  cards: readonly PairedServerAskCard[]
  uncapped?: boolean
}): React.JSX.Element {
  const { submitting, decide } = usePairedServerAskDecisions(bot)
  return (
    <div
      className={
        uncapped ? undefined : 'scrollbar-sleek max-h-[40%] min-h-0 shrink-[4] overflow-y-auto'
      }
      data-native-chat-paired-server-asks=""
    >
      {cards.map((card) => (
        <div key={card.messageId} data-native-chat-paired-server-ask={card.messageId}>
          <PairedServerAskCardView
            card={card}
            botName={bot.name}
            submitting={submitting.get(card.messageId)}
            onDecide={(decision) => decide(card, decision)}
          />
        </div>
      ))}
    </div>
  )
}

export function PairedServerAskCardView({
  card,
  botName,
  submitting,
  onDecide
}: {
  card: PairedServerAskCard
  botName: string
  submitting: Decision | undefined
  onDecide: (decision: Decision) => void
}): React.JSX.Element {
  const t = useTranslate()
  const legacy = card.kind !== 'server_access'
  // Each title takes the fallback in its own grammatical case, as the Needs you row's does.
  const server =
    card.serverName ||
    (legacy
      ? t('components.native-chat.pairedServerAsk.thisServer', 'this server')
      : t('bots.needs.pairedAskThisServer', 'this server'))
  // An older host asks per message, so its card keeps its own choices.
  const options = legacy
    ? [
        { label: t('components.native-chat.pairedServerAsk.once', 'Allow once'), send: 'once' },
        {
          label: t('components.native-chat.pairedServerAsk.always', 'Always allow {{server}}', {
            server
          }),
          send: 'always'
        },
        { label: t('components.native-chat.pairedServerAsk.deny', 'Deny'), send: 'deny' }
      ]
    : [
        { label: t('components.native-chat.pairedServerAsk.allow', 'Allow'), send: 'allow' },
        { label: t('components.native-chat.pairedServerAsk.notNow', 'Not now'), send: 'not_now' }
      ]
  const title = legacy
    ? t(
        'components.native-chat.pairedServerAsk.title',
        '{{from}} wants to message {{to}} on this computer',
        {
          from: card.from.sender?.bot?.name ?? card.from.sender?.name ?? card.from.label,
          to: botName
        }
      )
    : t(
        'components.native-chat.pairedServerAsk.serverTitle',
        'Let agents on {{server}} message bots here?',
        { server }
      )
  return (
    <NativeChatApprovalCard
      approval={{ title, options }}
      titleContent={
        legacy ? undefined : (
          <Trans
            i18n={i18n}
            defaults={t(
              'components.native-chat.pairedServerAsk.serverTitlePills',
              'Let agents on <server>{{server}}</server> message bots here?'
            )}
            values={{ server }}
            components={{
              server: <NativeChatPromptPill icon={Server} label={server} selected={false} />
            }}
          />
        )
      }
      onChoose={(option) => {
        if (isDecision(option)) {
          onDecide(option)
        }
      }}
      isSubmitting={submitting !== undefined}
      submittingOption={submitting}
      placement="stacked"
      wrapOptions
    />
  )
}
