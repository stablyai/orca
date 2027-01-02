// What bot background work reads from a bot's chats: bounded journal windows, never a whole chat.
import type { AgentJournalSnapshot } from '#shared/agent-session/journal/agent-session-journal-types'
import { refusedBeforeWrite } from '#shared/agent-session/lifecycle/stopping/agent-session-stopped-history'
import {
  indexBotGroupTurnStretches,
  indexedSubmissionOf
} from '#shared/bots/groups/bot-group-journal'
import {
  rowsOfTurn,
  type BotGroupTakesOver,
  type BotGroupTurnStretch
} from '#shared/bots/groups/bot-group-turn-takeovers'
import { botGroupWokenOperation } from '#shared/bots/groups/bot-group'
import type { ChatHostRuntime } from '../../runtime/session-tabs/chat/structured-chat-host-contract'
import { requireStructuredHost } from '../hosts/bot-structured-host'
import type { JournalOperationWindowAnchors } from '../../native-chat/agent-session-journal/operation-window/journal-domain-operation-window'
import {
  getStructuredAgentSessionHost,
  readStructuredJournal
} from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { type BotChatJournal, NO_BOT_MEMORY_SOURCES } from '../turns/bot-turn-rows'
import { isJournalReaderReplyLimitFailure } from '../../native-chat/agent-session-journal/sql-reader/journal-sql-reader-reply-limit'
import type { JournalSqlReads } from '../../native-chat/agent-session-journal/journal-sql-reads'
import type { JournalSqlReaderPool } from '../../native-chat/agent-session-journal/journal-sql-reader-pool'
import { gatherBotMemorySources } from '#shared/bots/turns/bot-memory-source'

type BotChatReads = {
  /** At least every user and assistant message observed at or after `since`, with the rows and
   *  submissions that say who opened each turn and which sends it took; callers still filter by time.
   *  Of a chat with more than one read may return, its newest turns; null when even one is too much. */
  messagesSince: (
    sessionId: string,
    since: number
  ) => Promise<Pick<AgentJournalSnapshot, 'items' | 'submissions'> | null>
  /** The items of the turns these group operations opened or name, keyed by operation. */
  turnItems: (
    sessionId: string,
    turns: readonly { operationId: string; workerDispatchIds?: readonly string[] }[],
    signal?: AbortSignal,
    takesOver?: BotGroupTakesOver,
    /** Filled with the operations whose latest send was refused before reaching the agent. */
    neverReached?: Set<string>
  ) => Promise<Map<string, BotGroupTurnStretch>>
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
  const readWith = async <T>(
    sessionId: string,
    run: (
      journal: Pick<JournalSqlReads, 'botMemorySources' | 'turnRanSince' | 'operationWindow'>
    ) => Promise<T>
  ): Promise<T | null> => {
    if (reads) {
      const journal = await reads(sessionId)
      return journal ? run(journal) : null
    }
    const host = getStructuredAgentSessionHost()
    return host ? readStructuredJournal(host, sessionId, run) : null
  }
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
    sourcesAfter: async (sessionId, after) =>
      (await readWith(sessionId, (journal) => journal.botMemorySources(after))) ??
      NO_BOT_MEMORY_SOURCES,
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
    latestTurn: (sessionId) =>
      readWith(sessionId, async (journal) => {
        const { snapshot } = await journal.operationWindow({
          caller: 'bot-chat-reads',
          latestTurns: 1,
          anchorsOnly: true,
          indexedOnly: true,
          withoutSends: true,
          withoutTurnAhead: true,
          withoutToolOutput: true,
          withoutReasoning: true
        })
        return snapshot.items
      }),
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

export function botChatReads(runtime: ChatHostRuntime): BotChatReads {
  // Tidy-up and group replies read messages and turns, never tool output.
  const window = async (
    sessionId: string,
    anchors: JournalOperationWindowAnchors,
    signal?: AbortSignal
  ) => {
    signal?.throwIfAborted()
    const host = await requireStructuredHost(runtime)
    return readStructuredJournal(host, sessionId, (reads) => {
      signal?.throwIfAborted()
      return reads.operationWindow(
        { caller: 'bot-chat-reads', ...anchors, withoutToolOutput: true },
        { signal }
      )
    })
  }
  return {
    // Tool calls and reasoning are nearly all of a long chat, and can pass the reader's reply limit.
    messagesSince: async (sessionId, since) => {
      const read = (from: JournalOperationWindowAnchors) =>
        window(sessionId, { ...from, turnShape: true, withoutReasoning: true }).catch(
          (error: unknown) => {
            if (!isJournalReaderReplyLimitFailure(error)) {
              throw error
            }
            return null
          }
        )
      const all = await read({ observedSince: since })
      if (all) {
        return all.snapshot
      }
      // Too much for one read: its newest turns, twice as many while they fit.
      let newest: AgentJournalSnapshot | null = null
      for (let turns = 1; ; turns *= 2) {
        const more = await read({ latestTurns: turns })
        newest = more?.snapshot ?? newest
        if (more?.complete) {
          return newest
        }
        if (!more) {
          break
        }
      }
      // The turn ahead comes along above, and may be the large one.
      newest ??= (await read({ latestTurns: 1, withoutTurnAhead: true }))?.snapshot ?? null
      if (newest) {
        console.warn('[bots] read only the newest turns of a large chat', sessionId)
      }
      return newest
    },
    turnItems: async (sessionId, turns, signal, takesOver, neverReached) => {
      if (turns.length === 0) {
        return new Map()
      }
      const wokenPrefix = botGroupWokenOperation(sessionId, '')
      const wokenItemId = ({ operationId }: { operationId: string }) =>
        operationId.startsWith(wokenPrefix) ? operationId.slice(wokenPrefix.length) : undefined
      const { snapshot } = await window(
        sessionId,
        {
          operationIds: turns.map((turn) => turn.operationId),
          itemIds: turns.flatMap((turn) => wokenItemId(turn) ?? []),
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
        turns.map((turn) => {
          const itemId = wokenItemId(turn)
          return [
            turn.operationId,
            itemId
              ? { items: rowsOfTurn(snapshot, itemId) }
              : read(turn.operationId, turn.workerDispatchIds)
          ]
        })
      )
    }
  }
}
