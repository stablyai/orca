// What a bot chat's turn rows say about its turns: who opened one, when, and whether another ran.

import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { isRootAgentJournalItem } from '../../shared/agent-session/journal/agent-session-journal-producer'
import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  structuredAgentTurnAnchors,
  type NativeChatTurnJournal
} from '../../shared/native-chat/transcript/turns/native-chat-turn-membership'
import {
  agentJournalTurnOpener,
  type AgentJournalTurnOpenerRows
} from '../../shared/agent-session/journal/agent-session-journal-turn-opener'
import {
  type BotMemorySources,
  botMemorySourceLabel,
  botMemorySourceWindow,
  botMemorySourcesOf,
  isOwnerMemoryMessage
} from '../../shared/bots/bot-memory-source'

/** The ended turn was a completed real turn (any sender): not Orca's kickoff, a restart continuation, or a command. */
export function realTurnCompleted(journal: AgentJournalTurnOpenerRows, turnId: string): boolean {
  const turn = journal.items.findLast(
    ({ body }) => body.kind === 'turn' && body.turnId === turnId && body.state !== 'running'
  )?.body
  const ok =
    turn?.kind === 'turn' &&
    turn.state === 'completed' &&
    (turn.outcome === undefined || turn.outcome === 'success')
  const body = ok && turn.userItemId ? agentJournalTurnOpener(journal, turn.userItemId)?.body : null
  return (
    body?.kind === 'message' &&
    body.role === 'user' &&
    body.origin !== 'bot-created' &&
    body.origin !== 'restart-continuation' &&
    body.command === undefined &&
    body.sentAs === undefined
  )
}

/** When the ended turn was asked for; null when its row doesn't say. */
export function turnOpenedAt(
  items: readonly AgentJournalRenderItem[],
  turnId: string
): number | null {
  const turn = items.findLast(({ body }) => body.kind === 'turn' && body.turnId === turnId)
  return turn?.body.kind === 'turn' ? (turn.body.requestedAt ?? turn.body.startedAt ?? null) : null
}

/** When a turn end's journal rows show `turnId` (or an empty refused-send window after a prior
 *  settled turn) and no observed turn is running or missing `completedAt`; null otherwise so the
 *  session stays eligible as a concurrent peer. */
export function turnSettledAt(
  items: readonly AgentJournalRenderItem[],
  turn: readonly AgentJournalRenderItem[],
  turnId: string,
  previous: number | null
): number | null {
  let sawEnded = false
  let latest = previous
  for (const { body } of items) {
    if (body.kind !== 'turn') {
      continue
    }
    if (
      body.state === 'running' ||
      body.completedAt === undefined ||
      !Number.isFinite(body.completedAt)
    ) {
      return null
    }
    if (body.turnId === turnId) {
      sawEnded = true
    }
    latest = latest === null ? body.completedAt : Math.max(latest, body.completedAt)
  }
  return sawEnded || turn.length === 0 ? latest : null
}

/** The ended turn's rows within `window`: from its opener on, when its row names one. */
export function turnRows(
  journal: AgentJournalTurnOpenerRows,
  turnId: string,
  window: readonly AgentJournalRenderItem[]
): readonly AgentJournalRenderItem[] {
  const turn = journal.items.findLast(({ body }) => body.kind === 'turn' && body.turnId === turnId)
  const opener = turn?.body.kind === 'turn' ? turn.body.userItemId : undefined
  const from = opener ? agentJournalTurnOpener(journal, opener)?.sequence : undefined
  return from === undefined ? window : window.filter((item) => item.sequence >= from)
}

/** A user message with no from, origin or memorySource tag: not mail, a connector's or an
 *  automation run's. */
export const isUntaggedUserMessage = (body: AgentJournalItemBody): boolean =>
  body.kind === 'message' &&
  body.role === 'user' &&
  !body.from &&
  !body.origin &&
  !body.memorySource

/** The turns only the owner asked, read from the provider's records: the opener each turn record
 *  names is the owner's, and no send it took as a steer, nor any message the host placed in it,
 *  came from someone else. A message's scope alone never makes a turn the owner's. */
export function ownerOnlyTurns(
  journal: Pick<NativeChatTurnJournal, 'items' | 'submissions'>
): ReadonlySet<string> {
  const { items, submissions } = journal
  const byId = new Map(items.map((item) => [item.itemId, item]))
  const ownerTurns = new Set<string>()
  const otherTurns = new Set<string>()
  for (const [turnId, openerId] of structuredAgentTurnAnchors(items, submissions)) {
    const opener = byId.get(openerId)?.body
    if (opener && isUntaggedUserMessage(opener)) {
      ownerTurns.add(turnId)
    }
  }
  // A steer whose row isn't read may be anyone's.
  for (const { answeredInTurn, clientMessageId } of submissions) {
    const steer = byId.get(agentJournalSubmissionKey(clientMessageId))?.body
    if (answeredInTurn?.via === 'steer' && (!steer || !isUntaggedUserMessage(steer))) {
      otherTurns.add(answeredInTurn.turnItemId)
    }
  }
  for (const { body, turnScope } of items) {
    if (
      turnScope?.kind === 'turn' &&
      body.kind === 'message' &&
      body.role === 'user' &&
      !isUntaggedUserMessage(body)
    ) {
      otherTurns.add(turnScope.turnItemId)
    }
  }
  for (const turn of otherTurns) {
    ownerTurns.delete(turn)
  }
  return ownerTurns
}

/** A bot's conversations as a turn end reads them, never more of a chat than the end needs. */
export type BotChatJournal = {
  /** Where the chat's person messages after `after` came from; all of them when null (a chat's
   *  first end since Orca started can't tell where its last end read through). Never its rows. */
  sourcesAfter: (sessionId: string, after: number | null) => Promise<BotMemorySources>
  /** Batched multi-session `sourcesAfter` for peers in one host database read. */
  sourcesAfterMany: (
    sessions: readonly { sessionId: string; after: number | null }[]
  ) => Promise<BotMemorySources>
  latestTurn: (
    sessionId: string,
    includePrompt?: boolean
  ) => Promise<readonly AgentJournalRenderItem[] | null>
  /** Batched multi-session `turnRanSince` (up to `limit` matches) in one host database read. */
  turnsRanSince: (
    sessionIds: readonly string[],
    opened: number | null,
    limit: number
  ) => Promise<readonly string[]>
}

export const NO_BOT_MEMORY_SOURCES: BotMemorySources = { places: [], urls: [] }

export const NO_BOT_CHAT_JOURNAL: BotChatJournal = {
  sourcesAfter: async () => NO_BOT_MEMORY_SOURCES,
  sourcesAfterMany: async () => NO_BOT_MEMORY_SOURCES,
  latestTurn: async () => [],
  turnsRanSince: async () => []
}

/** Rows of an overlapping peer's latest active root turn after its last scanned sequence. */
export function peerTurnRows(
  rows: readonly AgentJournalRenderItem[],
  peer: BotTurnBeside,
  opened: number | null
): readonly AgentJournalRenderItem[] {
  const latest = rows.findLast((item) => isRootAgentJournalItem(item) && item.body.kind === 'turn')
  if (
    latest?.body.kind !== 'turn' ||
    (latest.body.state !== 'running' &&
      opened !== null &&
      (latest.body.completedAt ?? opened) < opened)
  ) {
    return []
  }
  // Only a prompt for this turn can confirm a sender in the combined peer history.
  const opener = latest.body.userItemId
  const prompt = rows.findLast((item) =>
    opener
      ? item.itemId === opener
      : item.sequence < latest.sequence &&
        isRootAgentJournalItem(item) &&
        (item.body.kind === 'turn' || (item.body.kind === 'message' && item.body.role === 'user'))
  )
  return rows.filter(
    (item) =>
      (peer.scannedThrough === null || item.sequence > peer.scannedThrough) &&
      ((item === prompt && item.body.kind === 'message') ||
        (item.turnScope?.kind === 'turn'
          ? item.turnScope.turnItemId === latest.itemId
          : item.sequence >= latest.sequence))
  )
}

/** One of the bot's conversations at a turn end, and where its last end read through. */
export type BotTurnBeside = { sessionId: string; scannedThrough: number | null; epoch?: number }

/** Same-bot peers that may have overlapped a turn opened at `opened` (settled-before peers excluded). */
export function eligibleTurnPeers(
  given: ReadonlyMap<
    string,
    {
      botId: string
      scannedThrough: number | null
      turnActive: boolean
      lastTurnCompletedAt: number | null
      turnEpoch: number
    }
  >,
  sessionId: string,
  botId: string,
  opened: number | null
): BotTurnBeside[] {
  const peers: BotTurnBeside[] = []
  for (const [id, other] of given) {
    if (
      id !== sessionId &&
      other.botId === botId &&
      (opened === null ||
        other.turnActive ||
        other.lastTurnCompletedAt === null ||
        other.lastTurnCompletedAt >= opened)
    ) {
      peers.push({ sessionId: id, scannedThrough: other.scannedThrough, epoch: other.turnEpoch })
    }
  }
  return peers
}

/** The bot's other conversations at a turn end, each read once and only when asked: where the facts
 *  the turn's window wrote came from, and whether no other turn ran beside it since `opened`. The
 *  ended chat's first end since start reads its whole history's sources, as its window opens there;
 *  `turn` is its rows after its last end otherwise. */
export function besideTurn(
  own: BotTurnBeside & { turn: readonly AgentJournalRenderItem[] },
  opened: number | null,
  chats: BotChatJournal,
  conversations: () => readonly BotTurnBeside[],
  maxConcurrent: number
) {
  const peerKey = (peers: readonly BotTurnBeside[]): string =>
    peers.map((peer) => `${peer.sessionId}:${peer.epoch ?? ''}`).join('\0')
  let sourceKey: string | undefined
  let source:
    | Promise<{
        history: string | null
        checkPeerSource: boolean
        inline: (rows: readonly AgentJournalRenderItem[] | undefined) => string | null
      }>
    | undefined
  let concurrentKey: string | undefined
  let concurrent: Promise<BotTurnBeside[]> | undefined
  // An unreadable conversation may have run beside this one. Re-check if peer activity changed.
  const alongside = () => {
    const peers = conversations()
    const key = peerKey(peers)
    if (concurrent === undefined || concurrentKey !== key) {
      concurrentKey = key
      concurrent = (async () => {
        if (peers.length === 0) {
          return []
        }
        const limit = maxConcurrent + 1
        const byId = new Map(peers.map((peer) => [peer.sessionId, peer]))
        const ran = await chats
          .turnsRanSince(
            peers.map((peer) => peer.sessionId),
            opened,
            limit
          )
          .catch(() => peers.slice(0, limit).map((peer) => peer.sessionId))
        return ran.flatMap((id) => {
          const peer = byId.get(id)
          return peer ? [peer] : []
        })
      })()
    }
    return concurrent
  }
  return {
    sources: () => {
      const peers = conversations()
      const key = peerKey(peers)
      if (source === undefined || sourceKey !== key) {
        sourceKey = key
        source = (async () => {
          const peerBatch = peers.map(({ sessionId, scannedThrough }) => ({
            sessionId,
            after: scannedThrough
          }))
          // Unread history may hold an outside source: no label beats crediting the owner. The turn's
          // own rows, already in that history, come after it.
          const [ownHistory, peerSources] = await Promise.all([
            own.scannedThrough === null ? chats.sourcesAfter(own.sessionId, null) : null,
            peerBatch.length > 0 ? chats.sourcesAfterMany(peerBatch) : NO_BOT_MEMORY_SOURCES
          ])
          const current = botMemorySourcesOf(own.turn.map(({ body }) => body))
          const { label, mixed } = botMemorySourceWindow([
            ...(ownHistory ? [ownHistory] : []),
            current,
            peerSources
          ])
          // A manual edit during an owner-only chat stays unmarked even without an agent writer.
          const ownerOnly =
            label === null &&
            own.turn.some(({ body }) => isOwnerMemoryMessage(body)) &&
            (await alongside()).length === 0
          return {
            history: label,
            checkPeerSource: !mixed && peerSources.places.length > 0,
            inline: (rows: readonly AgentJournalRenderItem[] | undefined) => {
              // A peer can wake while the writer's edit proof is being read.
              if (peerKey(conversations()) !== key) {
                return 'unknown'
              }
              if (!rows || mixed) {
                return ownerOnly ? null : 'unknown'
              }
              const live =
                rows === own.turn ? current : botMemorySourcesOf(rows.map(({ body }) => body))
              return botMemorySourceLabel([live]) === label ? label : 'unknown'
            }
          }
        })()
      }
      return source
    },
    alongside,
    alone: async () => (await alongside()).length === 0
  }
}
