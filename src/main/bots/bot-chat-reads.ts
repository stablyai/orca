// What bot background work reads from a bot's chats: bounded journal windows, never a whole chat.
import type {
  AgentJournalRenderItem,
  AgentJournalSnapshot
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { indexBotGroupJournal } from '../../shared/bots/bot-group'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { requireStructuredHost } from './bot-chat-session'
import type { JournalOperationWindowAnchors } from '../native-chat/agent-session-journal/journal-domain-operation-window'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { type BotChatJournal, NO_BOT_MEMORY_SOURCES } from './bot-turn-rows'
import type { JournalSqlReads } from '../native-chat/agent-session-journal/journal-sql-reads'

export type BotChatReads = {
  /** At least every item observed at or after `since`, with the other items of their turns and
   *  the submissions that say which sends each turn took; callers still filter by time. */
  messagesSince: (
    sessionId: string,
    since: number
  ) => Promise<Pick<AgentJournalSnapshot, 'items' | 'submissions'>>
  /** The items of the turns these group operations opened, keyed by operation. */
  turnItems: (
    sessionId: string,
    turns: readonly { operationId: string; workerDispatchIds?: readonly string[] }[],
    signal?: AbortSignal
  ) => Promise<Map<string, AgentJournalRenderItem[]>>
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
        return []
      }
      const { snapshot } = await journal.operationWindow({
        latestTurns: 1,
        anchorsOnly: true,
        withoutTurnAhead: true,
        withoutToolOutput: true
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
    messagesSince: (sessionId, since) => window(sessionId, { observedSince: since }),
    turnItems: async (sessionId, turns, signal) => {
      if (turns.length === 0) {
        return new Map()
      }
      const read = indexBotGroupJournal(
        await window(
          sessionId,
          {
            operationIds: turns.map((turn) => turn.operationId),
            throughAnchoredTurns: true,
            anchorsOnly: true
          },
          signal
        )
      )
      return new Map(
        turns.map((turn) => [turn.operationId, read(turn.operationId, turn.workerDispatchIds)])
      )
    }
  }
}
