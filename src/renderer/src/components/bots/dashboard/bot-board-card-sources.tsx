import { memo, useEffect, useEffectEvent, useMemo, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useWorktreeAgentRows } from '@/components/sidebar/workspace-card/activity/useWorktreeAgentRows'
import { useTranslate } from '@/i18n/use-translate'
import { useBotOthersWorkScope, useBotOwnChats } from '@/lib/bot-own-work'
import { useAppStore } from '@/store'
import { chatPaneKey } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import { formatAgentToolPreview } from '../../../../../shared/agent-status/presentation/agent-row-tool-preview'
import { getAgentRowPrimaryText } from '../../../../../shared/agent-status/presentation/agent-row-primary-text'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import { botFallback } from '../../../../../shared/bots/bot-avatar-fallback'
import {
  BOT_BOARD_MAX_AVATAR_SRC,
  clipBotBoardText,
  type BotBoardCard,
  type BotBoardSnapshot
} from '../../../../../shared/bots/bot-board-snapshot'
import type { BotRowLine, BotRowPlace } from '../../../../../shared/bots/bot-row-line'
import type { BotGroup } from '../../../../../shared/bots/bot-group'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import { useBotAvatarLook } from '../bot-avatar-image'
import { useBotRowDetails } from '../BotHoverDetails'
import { askOf } from '../BotHoverNeedsYou'
import { getBotPurpose } from '../bot-purpose-cache'
import { botSidebarEntryKey } from '../bot-sidebar-entry-keys'
import { useBotNow } from '../use-bot-now'
import type { BotDashboardFact } from './use-bot-dashboard-facts'

const NO_LINKS: NonNullable<FolderWorkspace['externalConversations']> = []

/** The bot's newest exchange across its Home chat, linked threads and side chats, as the agents board shows a session's. */
function useBotLastExchange(fact: BotDashboardFact): AgentStatusEntry | null {
  const { bot, home } = fact
  const chats = useBotOwnChats(bot)
  const links = home.externalConversations ?? NO_LINKS
  // The panes its row line reads: Home chat, linked threads, side chats.
  const paneKeys = useMemo(
    () => [
      ...(bot.chatSessionId ? [chatPaneKey(bot.chatSessionId)] : []),
      ...links.map((link) => link.paneKey),
      ...(chats ?? []).map((chat) => chat.paneKey)
    ],
    [bot.chatSessionId, links, chats]
  )
  const entries = useAppStore(
    useShallow((state) =>
      paneKeys.flatMap((paneKey) => {
        const entry = state.agentStatusByPaneKey.get(paneKey)
        return entry && (entry.prompt || lastReply(entry)) ? [entry] : []
      })
    )
  )
  return entries.reduce<AgentStatusEntry | null>(
    (latest, entry) => (!latest || exchangeAt(entry) > exchangeAt(latest) ? entry : latest),
    null
  )
}

/** When the exchange's turn opened: tool and prompt pings advance `updatedAt`, not this. */
function exchangeAt(entry: AgentStatusEntry): number {
  return entry.turnStartedAt ?? entry.stateStartedAt
}

function lastReply(entry: AgentStatusEntry): string | undefined {
  return entry.lastAssistantMessageIsToolOutput
    ? entry.lastCompletedAssistantMessage
    : entry.lastAssistantMessage || entry.lastCompletedAssistantMessage
}

/** The first thing it waits on, in a line, as its hover card names them; read only in Needs you. */
function useBotFirstAsk(fact: BotDashboardFact, read: boolean): string | null {
  const t = useTranslate()
  const now = useBotNow(read ? fact.bot : null)
  const ask = read ? now.ownNeeds[0] : undefined
  if (!ask) {
    return null
  }
  const { title, detail } = askOf(ask, fact.bot, t)
  return `${title} · ${detail}`
}

/** Everything a card shows, read from the same hooks as the bot's sidebar row and hover card. */
function useBotBoardCard(fact: BotDashboardFact): BotBoardCard {
  const { bot, home, lane, unread } = fact
  const { workspaceId, status, hostLabel, down, description, line, limit } = useBotRowDetails(
    bot,
    home
  )
  const look = useBotAvatarLook(bot)
  const exchange = useBotLastExchange(fact)
  const others = useBotOthersWorkScope(bot)
  const current = useWorktreeAgentRows(workspaceId, true, bot.hostId).find(
    (row) => row.state === 'working' && !others.hasPane(row.paneKey)
  )
  const ask = useBotFirstAsk(fact, lane === 'needsYou' && !down && !bot.paused)
  const action = current
    ? formatAgentToolPreview(current.entry, current.state) || getAgentRowPrimaryText(current.entry)
    : ''
  const reply = exchange ? lastReply(exchange) : undefined
  const purpose = description ?? getBotPurpose(fact.key)
  // Sized for the pop-out relay, which rejects a whole board over its limits.
  return {
    key: fact.key,
    hostId: bot.hostId,
    botId: bot.id,
    name: clipBotBoardText(bot.name),
    avatarSrc: look.src && look.src.length <= BOT_BOARD_MAX_AVATAR_SRC ? look.src : null,
    avatarFallback: botFallback(bot),
    lane,
    unread,
    paused: bot.paused,
    down,
    status,
    hostLabel: hostLabel && clipBotBoardText(hostLabel),
    groupKeys: [...fact.groupKeys],
    purpose: purpose ? clipBotBoardText(purpose) : null,
    prompt: exchange?.prompt ? clipBotBoardText(exchange.prompt) : null,
    reply: reply ? clipBotBoardText(reply) : null,
    exchangeAt: exchange ? exchangeAt(exchange) : null,
    ask: ask && clipBotBoardText(ask),
    action: action ? clipBotBoardText(action) : null,
    line: line && clipLine(line),
    limit: limit && {
      place: limit.place && clipBotBoardText(limit.place),
      stop: { at: limit.stop.at, auto: limit.stop.auto }
    },
    lineAt: line?.kind === 'activity' ? line.at : null
  }
}

function clipPlace(place: BotRowPlace | null): BotRowPlace | null {
  return place && { source: place.source, label: clipBotBoardText(place.label) }
}

function clipLine(line: BotRowLine): BotRowLine {
  switch (line.kind) {
    case 'activity':
      return { ...line, place: clipPlace(line.place), text: clipBotBoardText(line.text) }
    case 'replying':
      return { ...line, place: clipPlace(line.place) }
    case 'wait':
      return { ...line, wait: { ...line.wait, label: clipBotBoardText(line.wait.label) } }
    default:
      return line
  }
}

/** Renders nothing: runs one bot's card hooks and reports the card when it changes. */
const BotBoardCardSource = memo(function BotBoardCardSource({
  fact,
  onCard
}: {
  fact: BotDashboardFact
  onCard: (card: BotBoardCard) => void
}): null {
  const card = useBotBoardCard(fact)
  // Keyed by its text: a fresh but equal card each render must not re-report.
  const signature = JSON.stringify(card)
  const report = useEffectEvent(() => onCard(card))
  useEffect(() => report(), [signature])
  return null
})

/** The board's cards in the facts' order: mount `sources` once, read `snapshot` where it renders. */
export function useBotBoardSnapshot(
  facts: readonly BotDashboardFact[],
  groups: readonly BotGroup[]
): { snapshot: BotBoardSnapshot; sources: React.ReactNode } {
  const [cardsByKey, setCardsByKey] = useState<ReadonlyMap<string, BotBoardCard>>(new Map())
  const [onCard] = useState(
    () =>
      (card: BotBoardCard): void =>
        setCardsByKey((current) => new Map(current).set(card.key, card))
  )
  const snapshot = useMemo(
    () => ({
      cards: facts.flatMap((fact) => cardsByKey.get(fact.key) ?? []),
      groups: groups.map((group) => ({ key: botSidebarEntryKey(group), name: group.name }))
    }),
    [facts, groups, cardsByKey]
  )
  const sources = facts.map((fact) => (
    <BotBoardCardSource key={fact.key} fact={fact} onCard={onCard} />
  ))
  return { snapshot, sources }
}
