// What bot background work reads from a bot's chats: bounded journal windows, never a whole chat.
import type { AgentJournalSnapshot } from '../../shared/agent-session/journal/agent-session-journal-types'
import { refusedBeforeWrite } from '../../shared/agent-session/lifecycle/stopping/agent-session-stopped-history'
import {
  indexBotGroupTurnStretches,
  indexedSubmissionOf
} from '../../shared/bots/bot-group-journal'
import type {
  BotGroupTakesOver,
  BotGroupTurnStretch
} from '../../shared/bots/bot-group-turn-takeovers'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { requireStructuredHost } from './bot-chat-session'
import type { JournalOperationWindowAnchors } from '../native-chat/agent-session-journal/journal-domain-operation-window'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { type BotChatJournal, NO_BOT_MEMORY_SOURCES } from './bot-turn-rows'
import type { JournalSqlReads } from '../native-chat/agent-session-journal/journal-sql-reads'
import type { JournalSqlReaderPool } from '../native-chat/agent-session-journal/journal-sql-reader-pool'
import {
  type BotMemorySources,
  botMemorySourcesOf,
  gatherBotMemorySources
} from '../../shared/bots/bot-memory-source'
import { isRootAgentJournalItem } from '../../shared/agent-session/journal/agent-session-journal-producer'
import { readAgentJournalTurnOutcome } from '../../shared/agent-session/lifecycle/records/agent-session-turn-record'

export type BotChatReads = {
  /** At least every user and assistant message observed at or after `since`, with the rows and
   *  submissions that say who opened each turn and which sends it took; callers still filter by time. */
  messagesSince: (
    sessionId: string,
    since: number
  ) => Promise<Pick<AgentJournalSnapshot, 'items' | 'submissions'>>
  /** The items of the turns these group operations opened, keyed by operation. */
  turnItems: (
    sessionId: string,
    turns: readonly { operationId: string; workerDispatchIds?: readonly string[] }[],
    signal?: AbortSignal,
    takesOver?: BotGroupTakesOver,
    /** Filled with the operations whose latest send was refused before reaching the agent. */
    neverReached?: Set<string>
  ) => Promise<Map<string, BotGroupTurnStretch>>
}

// On a cold resume, a user message can precede a late result of the previous turn.
async function resumedSources(
  journal: Pick<JournalSqlReads, 'operationWindow'> &
    Partial<Pick<JournalSqlReads, 'canonicalItemIds'>>,
  turnId: string
): Promise<BotMemorySources | null> {
  const {
    snapshot: { items }
  } = await journal.operationWindow({
    latestTurns: 1,
    anchorsOnly: true,
    indexedOnly: true,
    turnShape: true,
    withoutSends: true,
    withoutReasoning: true
  })
  const turns = items.filter((item) => item.body.kind === 'turn' && isRootAgentJournalItem(item))
  const current = turns.at(-1)
  const previous = turns.at(-2)
  if (
    current?.body.kind !== 'turn' ||
    current.body.turnId !== turnId ||
    readAgentJournalTurnOutcome(current.body) !== 'success' ||
    previous?.body.kind !== 'turn' ||
    previous.body.state !== 'completed' ||
    readAgentJournalTurnOutcome(previous.body) !== 'success'
  ) {
    return null
  }
  const key = previous.body.userItemId
  if (!key || key === current.body.userItemId) {
    return null
  }
  let opener = items.find((item) => item.itemId === key)
  if (!opener && journal.canonicalItemIds) {
    const [alias] = await journal.canonicalItemIds([key])
    opener = items.find((item) => item.itemId === alias?.canonicalItemId)
  }
  if (
    opener?.body.kind !== 'message' ||
    opener.body.role !== 'user' ||
    opener.sequence > previous.sequence
  ) {
    return null
  }
  return botMemorySourcesOf(
    items
      .filter(
        (item) =>
          item.sequence >= opener.sequence &&
          item !== opener &&
          !(item.turnScope?.kind === 'turn' && item.turnScope.turnItemId === previous.itemId)
      )
      .map((item) => item.body)
  )
}

/** A bot's chats as its turn ends read them, from the installed host; nothing before one is. */
export function botChatJournal(
  reads?: (
    sessionId: string
  ) => Promise<Pick<
    JournalSqlReads,
    'botMemorySources' | 'turnRanSince' | 'operationWindow'
  > | null>,
  database?: () => Pick<JournalSqlReaderPool, 'database'> | null
): BotChatJournal {
  const readSession =
    reads ??
    (async (sessionId: string) =>
      (await getStructuredAgentSessionHost()?.journalReads(sessionId)) ?? null)
  const readDatabase =
    database ??
    (reads
      ? () => null
      : () => getStructuredAgentSessionHost()?.deps.journalDatabase.readers ?? null)
  const readTurnRanSinceFallback = async (
    sessionIds: readonly string[],
    opened: number | null,
    limit: number,
    matched: string[]
  ): Promise<string[]> => {
    for (let i = 0; i < sessionIds.length && matched.length < limit; i += limit) {
      const batch = sessionIds.slice(i, i + limit)
      const ran = await Promise.all(
        batch.map(async (sessionId) =>
          (await readSession(sessionId)
            .then((journal) => journal?.turnRanSince(opened) ?? false)
            .catch(() => true))
            ? [sessionId]
            : []
        )
      )
      matched.push(...ran.flat())
    }
    return matched.slice(0, limit)
  }
  return {
    sourcesAfter: async (sessionId, after, resumedTurnId) => {
      const journal = await readSession(sessionId)
      if (!journal) {
        return NO_BOT_MEMORY_SOURCES
      }
      if (resumedTurnId && after === null) {
        const sources = await resumedSources(journal, resumedTurnId).catch(() => null)
        if (sources) {
          return sources
        }
      }
      return journal.botMemorySources(after)
    },
    sourcesAfterMany: async (sessions) => {
      if (sessions.length === 0) {
        return NO_BOT_MEMORY_SOURCES
      }
      const db = readDatabase()
      if (db) {
        const result = await db.database({ kind: 'bot-memory-sources-batch', sessions })
        if (result.kind !== 'bot-memory-sources-batch') {
          throw new Error(`journal reader answered ${result.kind} for bot-memory-sources-batch`)
        }
        if (result.unconverted.length === 0) {
          return result.sources
        }
        const afterById = new Map(sessions.map(({ sessionId, after }) => [sessionId, after]))
        const fallback = await Promise.all(
          result.unconverted.map(async (sessionId) =>
            readSession(sessionId)
              .then(
                (journal) =>
                  journal?.botMemorySources(afterById.get(sessionId) ?? null) ??
                  NO_BOT_MEMORY_SOURCES
              )
              .catch(() => NO_BOT_MEMORY_SOURCES)
          )
        )
        const gathered = gatherBotMemorySources()
        gathered.sources(result.sources)
        fallback.forEach(gathered.sources)
        return gathered.read()
      }
      const list = await Promise.all(
        sessions.map(({ sessionId, after }) =>
          readSession(sessionId)
            .then((journal) => journal?.botMemorySources(after) ?? NO_BOT_MEMORY_SOURCES)
            .catch(() => NO_BOT_MEMORY_SOURCES)
        )
      )
      const gathered = gatherBotMemorySources()
      list.forEach(gathered.sources)
      return gathered.read()
    },
    latestTurn: async (sessionId) => {
      const journal = await readSession(sessionId)
      if (!journal) {
        return null
      }
      const { snapshot } = await journal.operationWindow({
        latestTurns: 1,
        anchorsOnly: true,
        indexedOnly: true,
        withoutSends: true,
        withoutTurnAhead: true,
        withoutToolOutput: true,
        withoutReasoning: true
      })
      return snapshot.items
    },
    turnsRanSince: async (sessionIds, opened, limit) => {
      if (sessionIds.length === 0 || limit <= 0) {
        return []
      }
      const db = readDatabase()
      if (db) {
        const result = await db.database({
          kind: 'turns-ran-since',
          sessionIds,
          openedAt: opened,
          limit
        })
        if (result.kind !== 'turns-ran-since') {
          throw new Error(`journal reader answered ${result.kind} for turns-ran-since`)
        }
        const matched = [...result.sessionIds]
        if (matched.length >= limit || result.unconverted.length === 0) {
          return matched.slice(0, limit)
        }
        return readTurnRanSinceFallback(result.unconverted, opened, limit, matched)
      }
      return readTurnRanSinceFallback(sessionIds, opened, limit, [])
    }
  }
}

export function botChatReads(runtime: OrcaRuntimeService): BotChatReads {
  // Tidy-up and group replies read messages and turns, never tool output.
  const window = async (
    sessionId: string,
    anchors: JournalOperationWindowAnchors,
    signal?: AbortSignal
  ) => {
    signal?.throwIfAborted()
    const reads = await (await requireStructuredHost(runtime)).journalReads(sessionId)
    signal?.throwIfAborted()
    return (await reads.operationWindow({ ...anchors, withoutToolOutput: true }, { signal }))
      .snapshot
  }
  return {
    // Tool calls and reasoning are nearly all of a long chat, and can pass the reader's reply limit.
    messagesSince: (sessionId, since) =>
      window(sessionId, { observedSince: since, turnShape: true, withoutReasoning: true }),
    turnItems: async (sessionId, turns, signal, takesOver, neverReached) => {
      if (turns.length === 0) {
        return new Map()
      }
      const snapshot = await window(
        sessionId,
        {
          operationIds: turns.map((turn) => turn.operationId),
          throughAnchoredTurns: true,
          anchorsOnly: true
        },
        signal
      )
      const read = indexBotGroupTurnStretches(snapshot, takesOver)
      if (neverReached) {
        for (const { operationId } of turns) {
          const submission = indexedSubmissionOf(snapshot, operationId)
          if (submission && refusedBeforeWrite(submission)) {
            neverReached.add(operationId)
          }
        }
      }
      return new Map(
        turns.map((turn) => [turn.operationId, read(turn.operationId, turn.workerDispatchIds)])
      )
    }
  }
}
