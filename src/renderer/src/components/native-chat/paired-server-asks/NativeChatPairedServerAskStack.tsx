import { useMemo } from 'react'
import { useNativeChatMcpAppAsksShown } from '../mcp-apps/native-chat-mcp-app-chat'
import { Server } from 'lucide-react'
import { Trans } from 'react-i18next'
import { i18n } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import {
  usePairedServerAsks,
  usePairedServerCardsForHosts
} from '@/components/bots/use-paired-server-asks'
import { usePairedServerHosts } from '@/components/bots/use-paired-server-client-mentions'
import { NativeChatApprovalCard } from '../prompts/NativeChatApprovalCard'
import {
  usePairedServerAskDecisions,
  type PairedServerAskDecision
} from './use-paired-server-ask-decisions'
import {
  clientAsksFromJournal,
  mergePairedServerAskEntries,
  pairedServerAskEntryKey,
  resolveSenderChatPairedServerAsks,
  senderChatReceivingHosts,
  type PairedServerAskEntry
} from './sender-chat-paired-server-asks'
import { NativeChatPromptPill } from '../composer/editor/NativeChatPromptPill'
import type { AgentJournalItemBody } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { Bot } from '../../../../../shared/bot-types'
import type { PairedServerAskCard } from '../../../../../shared/rpc-contract/paired-server-asks-params'

type Decision = PairedServerAskDecision
const DECISIONS: readonly string[] = ['allow', 'not_now', 'once', 'always', 'deny']
const isDecision = (value: string): value is Decision => DECISIONS.includes(value)
const NO_ITEMS: readonly { body: AgentJournalItemBody }[] = []

function useSenderChatPairedServerAsks(
  journalItems: readonly { body: AgentJournalItemBody }[]
): readonly PairedServerAskEntry[] {
  const clientAsks = useMemo(() => clientAsksFromJournal(journalItems), [journalItems])
  const reads = usePairedServerHosts(clientAsks.length > 0)
  const hostIds = useMemo(() => senderChatReceivingHosts(clientAsks, reads), [clientAsks, reads])
  const cardsByHost = usePairedServerCardsForHosts(hostIds)
  return useMemo(
    () => resolveSenderChatPairedServerAsks({ clientAsks, reads, cardsByHost }),
    [clientAsks, reads, cardsByHost]
  )
}

/** A paired server's agents waiting to message agents here, pinned above the composer in both the
 *  receiving agent's Home chat and the sender's chat (for viewers who can act on that computer):
 *  one prompt per server, with nothing the server wrote. */
export function NativeChatPairedServerAskStack({
  bot,
  sessionId,
  items = NO_ITEMS,
  session,
  uncapped
}: {
  bot: Bot | null
  sessionId: string
  items?: readonly { body: AgentJournalItemBody }[]
  /** Reads live tail and displayed history rows so pending prompts stay pinned on older pages and
   *  held asks scrolled past the live tail remain answerable when viewed. */
  session?: {
    journalItems: readonly { body: AgentJournalItemBody }[]
    liveJournalItems: readonly { body: AgentJournalItemBody }[]
  }
  /** The caller caps and scrolls the stack along with what it keeps below it. */
  uncapped?: boolean
}): React.JSX.Element | null {
  const home = bot !== null && bot.chatSessionId === sessionId
  const homeCards = usePairedServerAsks(home ? bot : null)
  const liveItems = session?.liveJournalItems
  const displayedItems = session?.journalItems
  const senderItems = useMemo(() => {
    if (!liveItems && !displayedItems) {
      return items
    }
    if (!displayedItems || displayedItems === liveItems) {
      return liveItems ?? NO_ITEMS
    }
    if (!liveItems || liveItems.length === 0) {
      return displayedItems
    }
    return [...liveItems, ...displayedItems]
  }, [liveItems, displayedItems, items])
  const senderEntries = useSenderChatPairedServerAsks(senderItems)
  const entries = useMemo(
    () => mergePairedServerAskEntries(home && bot ? bot.hostId : null, homeCards, senderEntries),
    [home, bot, homeCards, senderEntries]
  )
  useNativeChatMcpAppAsksShown(sessionId, entries.length > 0)
  if (entries.length === 0) {
    return null
  }
  return <PairedServerAskCards botName={bot?.name} entries={entries} uncapped={uncapped} />
}

function PairedServerAskCards({
  botName,
  entries,
  uncapped
}: {
  botName?: string
  entries: readonly PairedServerAskEntry[]
  /** The caller caps and scrolls the stack along with what it keeps below it. */
  uncapped?: boolean
}): React.JSX.Element {
  const { submitting, decide } = usePairedServerAskDecisions()
  return (
    <div
      className={
        uncapped ? undefined : 'scrollbar-sleek max-h-[40%] min-h-0 shrink-[4] overflow-y-auto'
      }
      data-native-chat-paired-server-asks=""
    >
      {entries.map(({ hostId, card }) => {
        const key = pairedServerAskEntryKey(hostId, card.messageId)
        return (
          <div key={key} data-native-chat-paired-server-ask={card.messageId}>
            <PairedServerAskCardView
              card={card}
              botName={card.botName ?? botName ?? card.botId}
              submitting={submitting.get(key)}
              onDecide={(decision) => decide(hostId, card, decision)}
            />
          </div>
        )
      })}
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
        { label: t('components.native-chat.pairedServerAsk.once', 'Allow once'), send: 'once' },
        {
          label: t('components.native-chat.pairedServerAsk.alwaysAllow', 'Always allow'),
          send: 'allow'
        },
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
