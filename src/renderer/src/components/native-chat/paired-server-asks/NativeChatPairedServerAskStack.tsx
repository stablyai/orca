import { useMemo } from 'react'
import { useNativeChatMcpAppAsksShown } from '../mcp-apps/native-chat-mcp-app-chat'
import { useTranslate } from '@/i18n/use-translate'
import {
  usePairedServerAsks,
  usePairedServerCardsForHosts
} from '@/components/bots/hosts/use-paired-server-asks'
import { usePairedServerHosts } from '@/components/bots/hosts/use-paired-server-client-mentions'
import { NativeChatApprovalCard } from '../prompts/NativeChatApprovalCard'
import { NativeChatPairedServerAccessCard } from './NativeChatPairedServerAccessCard'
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
  if (card.kind === 'server_access') {
    return (
      <NativeChatPairedServerAccessCard
        serverName={card.serverName}
        submitting={submitting}
        onDecide={onDecide}
      />
    )
  }
  // An older host asks per message, so its card keeps its own choices.
  const server =
    card.serverName || t('components.native-chat.pairedServerAsk.thisServer', 'this server')
  const options = [
    { label: t('components.native-chat.pairedServerAsk.once', 'Allow once'), send: 'once' },
    {
      label: t('components.native-chat.pairedServerAsk.always', 'Always allow {{server}}', {
        server
      }),
      send: 'always'
    },
    { label: t('components.native-chat.pairedServerAsk.deny', 'Deny'), send: 'deny' }
  ]
  const title = t(
    'components.native-chat.pairedServerAsk.title',
    '{{from}} wants to message {{to}} on this computer',
    {
      from: card.from.sender?.bot?.name ?? card.from.sender?.name ?? card.from.label,
      to: botName
    }
  )
  return (
    <NativeChatApprovalCard
      approval={{ title, options }}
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
