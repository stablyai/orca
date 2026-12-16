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
  botMemorySourcesOf
} from '../../shared/bots/bot-memory-source'
import type { Bot } from '../../shared/bot-types'
import { typedByKnownOther } from './bot-typed-in-orca'

/** The ended turn was opened by the owner's words or card click: not Orca's kickoff, a connector's
 *  message, an automation run's prompt, another agent's mail or a teammate's words. A turn id can repeat; the last is it. */
export function ownerOpened(
  journal: AgentJournalTurnOpenerRows,
  turnId: string,
  bot: Pick<Bot, 'shares'>
): boolean {
  const turn = journal.items.findLast(
    ({ body }) => body.kind === 'turn' && body.turnId === turnId && body.state !== 'running'
  )
  const opener = turn?.body.kind === 'turn' ? turn.body.userItemId : undefined
  const body = opener ? agentJournalTurnOpener(journal, opener)?.body : undefined
  return (
    body?.kind === 'message' &&
    body.role === 'user' &&
    !body.from &&
    !body.memorySource &&
    // A teammate's words, typed on their own device, are not the owner's.
    !typedByKnownOther(bot, body.typedBy) &&
    (body.origin === undefined || body.origin === 'card-answer')
  )
}

/** The ended turn was a completed real turn (any sender): not Orca's kickoff or a command. */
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
 *  automation run's. Looser than ownerOpened: a teammate's words pass, a card answer doesn't. */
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
  latestTurn: (sessionId: string) => Promise<readonly AgentJournalRenderItem[] | null>
  /** Whether any of the chat's turns ran at some point since `opened` (any, when that is unknown). */
  turnRanSince: (sessionId: string, opened: number | null) => Promise<boolean>
}

export const NO_BOT_MEMORY_SOURCES: BotMemorySources = { places: [], urls: [] }

export const NO_BOT_CHAT_JOURNAL: BotChatJournal = {
  sourcesAfter: async () => NO_BOT_MEMORY_SOURCES,
  latestTurn: async () => [],
  turnRanSince: async () => false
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
export type BotTurnBeside = { sessionId: string; scannedThrough: number | null }

/** The bot's other conversations at a turn end, each read once and only when asked: where the facts
 *  the turn's window wrote came from, and whether no other turn ran beside it since `opened`. The
 *  ended chat's first end since start reads its whole history's sources, as its window opens there;
 *  `turn` is its rows after its last end otherwise. */
export function besideTurn(
  own: BotTurnBeside & { turn: readonly AgentJournalRenderItem[] },
  opened: number | null,
  chats: BotChatJournal,
  conversations: () => readonly BotTurnBeside[]
) {
  let listed: readonly BotTurnBeside[] | undefined
  const others = () => (listed ??= conversations())
  let source: Promise<string | null> | undefined
  let concurrent: Promise<BotTurnBeside[]> | undefined
  // An unreadable conversation may have run beside this one.
  const alongside = () =>
    (concurrent ??= Promise.all(
      others().map(async (other) =>
        (await chats.turnRanSince(other.sessionId, opened).catch(() => true)) ? [other] : []
      )
    ).then((peers) => peers.flat()))
  const turnSources = (): BotMemorySources => botMemorySourcesOf(own.turn.map(({ body }) => body))
  return {
    label: () =>
      (source ??= Promise.all([
        // Unread history may hold an outside source: no label beats crediting the owner. The turn's
        // own rows, already in that history, come after it.
        ...(own.scannedThrough === null ? [chats.sourcesAfter(own.sessionId, null)] : []),
        Promise.resolve(turnSources()),
        ...others().map(({ sessionId, scannedThrough }) =>
          chats.sourcesAfter(sessionId, scannedThrough).catch(() => NO_BOT_MEMORY_SOURCES)
        )
      ]).then(botMemorySourceLabel)),
    alongside,
    alone: async () => (await alongside()).length === 0
  }
}
