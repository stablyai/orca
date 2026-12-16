// What bot background work reads from a bot's chats: bounded journal windows, never a whole chat.
import type { AgentJournalSnapshot } from '../../shared/agent-session/journal/agent-session-journal-types'
import { indexBotGroupTurnStretches } from '../../shared/bots/bot-group-journal'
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
    takesOver?: BotGroupTakesOver
  ) => Promise<Map<string, BotGroupTurnStretch>>
}

/** A bot's chats as its turn ends read them, from the installed host; nothing before one is. */
export function botChatJournal(
  reads: (
    sessionId: string
  ) => Promise<Pick<
    JournalSqlReads,
    'botMemorySources' | 'turnRanSince' | 'operationWindow'
  > | null> = async (sessionId) =>
    (await getStructuredAgentSessionHost()?.journalReads(sessionId)) ?? null
): BotChatJournal {
  return {
    sourcesAfter: async (sessionId, after) =>
      (await (await reads(sessionId))?.botMemorySources(after)) ?? NO_BOT_MEMORY_SOURCES,
    latestTurn: async (sessionId) => {
      const journal = await reads(sessionId)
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
    turnRanSince: async (sessionId, opened) =>
      (await (await reads(sessionId))?.turnRanSince(opened)) ?? false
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
    turnItems: async (sessionId, turns, signal, takesOver) => {
      if (turns.length === 0) {
        return new Map()
      }
      const read = indexBotGroupTurnStretches(
        await window(
          sessionId,
          {
            operationIds: turns.map((turn) => turn.operationId),
            throughAnchoredTurns: true,
            anchorsOnly: true
          },
          signal
        ),
        takesOver
      )
      return new Map(
        turns.map((turn) => [turn.operationId, read(turn.operationId, turn.workerDispatchIds)])
      )
    }
  }
}
