// What a bot chat's turn rows say about its turns: who opened one, when, and whether another ran.

import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalCursor } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import { isRootAgentJournalItem } from '../../../shared/agent-session/journal/agent-session-journal-producer'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  structuredAgentTurnAnchors,
  type NativeChatTurnJournal
} from '../../../shared/native-chat/transcript/turns/native-chat-turn-membership'
import {
  agentJournalTurnOpener,
  type AgentJournalTurnOpenerRows
} from '../../../shared/agent-session/journal/agent-session-journal-turn-opener'
import {
  ANOTHER_AGENT,
  type BotMemorySources,
  type BotMemoryAfter,
  botMemorySourceLabel,
  botMemorySourcesOf
} from '../../../shared/bots/turns/bot-memory-source'
import { ownerAndAgentTurn } from './bot-typed-in-orca'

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

/** The items of every turn a message `matches` picks opened or joined, and of the turns after it up to
 *  the next one a message `persons` picks opened: what goes on between may be for the same person. Of a
 *  turn with a message `mayMatch` picks, only those after it. With `unseenStart`, also all before the
 *  first message `matches` or `persons` picks. */
export function itemsOfTurnsWith(
  { items, submissions }: Pick<NativeChatTurnJournal, 'items' | 'submissions'>,
  {
    matches,
    mayMatch,
    persons,
    unseenStart
  }: {
    matches: (body: AgentJournalItemBody) => boolean
    mayMatch: (body: AgentJournalItemBody) => boolean
    persons: (item: AgentJournalRenderItem) => boolean
    unseenStart: boolean
  }
): ReadonlySet<string> {
  const idsOf = (picks: (item: AgentJournalRenderItem) => boolean) =>
    new Set(items.flatMap((item) => (picks(item) ? item.itemId : [])))
  const found = idsOf(({ body }) => matches(body))
  if (found.size === 0 && !unseenStart) {
    return found
  }
  const placed = new Map([
    ...submissions.map(
      (sent) =>
        [agentJournalSubmissionKey(sent.clientMessageId), sent.answeredInTurn?.turnItemId] as const
    ),
    ...items.flatMap(({ itemId, turnScope }) =>
      turnScope?.kind === 'turn' ? [[itemId, turnScope.turnItemId] as const] : []
    )
  ])
  const anchors = structuredAgentTurnAnchors(items, submissions)
  const messages = [...anchors].map(([turnId, id]) => [id, turnId] as const)
  const turnsWith = (ids: ReadonlySet<string>) =>
    new Set(
      [...placed, ...messages].flatMap(([id, turnId]) => (turnId && ids.has(id) ? turnId : []))
    )
  const turns = turnsWith(found)
  const mayBe = turnsWith(idsOf(({ body }) => mayMatch(body)))
  const seen = idsOf(persons)
  let goesOn = unseenStart
  for (const [turnId, openerId] of anchors) {
    if (goesOn && !seen.has(openerId)) {
      turns.add(turnId)
    }
    goesOn = turns.has(turnId) || mayBe.has(turnId)
  }
  const theirs = [...placed, ...messages].filter(([, turnId]) => turnId && turns.has(turnId))
  const first = items.findIndex(({ itemId }) => seen.has(itemId) || found.has(itemId))
  const unseen = unseenStart ? items.slice(0, first === -1 ? undefined : first) : []
  return new Set([
    ...found,
    ...theirs.map(([itemId]) => itemId),
    ...unseen.map(({ itemId }) => itemId)
  ])
}

/** A bot's conversations as a turn end reads them, never more of a chat than the end needs. */
export type BotChatJournal = {
  /** Where the chat's person messages after `after` came from; all of them when null or when it
   *  names another journal epoch. Never its rows. */
  sourcesAfter: (sessionId: string, after: BotMemoryAfter) => Promise<BotMemorySources>
  /** Batched multi-session `sourcesAfter` for peers in one host database read. */
  sourcesAfterMany: (
    sessions: readonly { sessionId: string; after: BotMemoryAfter }[]
  ) => Promise<BotMemorySources>
  latestTurn: (sessionId: string) => Promise<readonly AgentJournalRenderItem[] | null>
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
  return rows.filter(
    (item) =>
      (peer.scannedThrough === null || item.sequence > peer.scannedThrough) &&
      (item.turnScope?.kind === 'turn'
        ? item.turnScope.turnItemId === latest.itemId
        : item.sequence >= latest.sequence)
  )
}

/** One of the bot's conversations at a turn end, and where its last end read through. */
export type BotTurnBeside = {
  sessionId: string
  scannedThrough: number | null
  /** Where its sources start while `scannedThrough` is null. */
  resumedAfter?: AgentJournalCursor | null
  epoch?: number
  untagged?: boolean
}

/** Same-bot peers that may have overlapped a turn opened at `opened` (settled-before peers excluded). */
export function eligibleTurnPeers(
  given: ReadonlyMap<
    string,
    {
      botId: string
      scannedThrough: number | null
      resumedAfter: AgentJournalCursor | null
      turnActive: boolean
      untaggedEpoch: number | null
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
      peers.push({
        sessionId: id,
        scannedThrough: other.scannedThrough,
        resumedAfter: other.resumedAfter,
        epoch: other.turnEpoch,
        untagged: other.untaggedEpoch !== null || other.scannedThrough === null
      })
    }
  }
  return peers
}

/** The bot's other conversations at a turn end, each read once and only when asked: where the facts
 *  the turn's window wrote came from, and whether no other turn ran beside it since `opened`. The
 *  ended chat's first end since start reads its history's sources, all of them unless it knows where
 *  it resumed; its rows after its last end otherwise. */
export function besideTurn(
  own: BotTurnBeside & { journal: AgentJournalTurnOpenerRows; turnId: string },
  opened: number | null,
  chats: BotChatJournal,
  conversations: () => readonly BotTurnBeside[],
  maxConcurrent: number,
  /** False: every line reads as new, whoever wrote it, so its source may be any of them. */
  recordKnown: boolean
) {
  const peerKey = (peers: readonly BotTurnBeside[]): string =>
    peers.map((peer) => `${peer.sessionId}:${peer.epoch ?? ''}`).join('\0')
  let sourceKey: string | undefined
  let source: Promise<string | null> | undefined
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
  const sourcesFrom = (chat: BotTurnBeside): BotMemoryAfter =>
    chat.scannedThrough ?? (recordKnown ? (chat.resumedAfter ?? null) : null)
  const since = own.scannedThrough
  const turnSources = (): BotMemorySources =>
    botMemorySourcesOf(
      own.journal.items
        .filter(({ sequence }) => since === null || sequence > since)
        .map(({ body }) => body)
    )
  return {
    label: () => {
      const peers = conversations()
      const key = peerKey(peers)
      if (source === undefined || sourceKey !== key) {
        sourceKey = key
        source = (async (): Promise<string | null> => {
          // Unread history may hold an outside source: no label beats crediting the owner. The turn's
          // own rows, already in that history, come after it.
          const [ownHistory, ran] = await Promise.all([
            own.scannedThrough === null
              ? chats.sourcesAfter(own.sessionId, sourcesFrom(own))
              : null,
            alongside()
          ])
          const ranIds = new Set(ran.map(({ sessionId }) => sessionId))
          // An idle chat wrote nothing here, unless no turn end here has marked what it did.
          const writers =
            recordKnown && ran.length <= maxConcurrent
              ? peers.filter((peer) => peer.untagged || ranIds.has(peer.sessionId))
              : peers
          const peerBatch = writers.map((peer) => ({
            sessionId: peer.sessionId,
            after: sourcesFrom(peer)
          }))
          const peerSources =
            peerBatch.length > 0 ? await chats.sourcesAfterMany(peerBatch) : NO_BOT_MEMORY_SOURCES
          const both = ownerAndAgentTurn(own.journal, own.turnId)
          const label = botMemorySourceLabel(
            [...(ownHistory ? [ownHistory] : []), turnSources(), peerSources],
            // Never where a line may be another chat's, or left by a turn from before Orca started.
            both && since !== null && writers.length === 0
          )
          // The turn's mail may be read already: still never the owner's alone.
          return label ?? (both ? ANOTHER_AGENT : null)
        })()
      }
      return source
    },
    alongside,
    alone: async () => (await alongside()).length === 0
  }
}
