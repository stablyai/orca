// A host's turn ends, told to its turn context: each reply once final, each end once its work settles.
import { agentSessionInstructionsContext } from '../records/agent-session-instructions-receipt'
import type { AgentSessionRecordStore } from '../records/agent-session-record-store'
import type { BotHomeDigests } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type { AgentJournalPlainStatusItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import {
  readTurnEndedItems,
  type StructuredAgentSessionTurnContext
} from '../../../native-chat/agent-session-wire/structured-agent-session-turn-context'

type TurnReceiptWriter = {
  store: Pick<AgentSessionRecordStore, 'getRecord' | 'updateRecord'>
  logger: Pick<StructuredAgentSessionLogger, 'warn'>
}

async function recordTurnEdits(
  { store, logger }: TurnReceiptWriter,
  sessionId: string,
  pending: Promise<BotHomeDigests | null>
): Promise<void> {
  try {
    const record = store.getRecord(sessionId)
    const botHomeDigests = await pending
    if (record && botHomeDigests) {
      await store.updateRecord(sessionId, {
        kind: 'instructions-key',
        receipt: {
          sessionId,
          fence: record.lease.runtimeFence,
          context: agentSessionInstructionsContext(record),
          expectedHomeDigests: record.botHomeDigests ?? null,
          botHomeDigests
        }
      })
    }
  } catch (error) {
    logger.warn('recording the files a chat edited failed', {
      scope: 'turn-context',
      sessionId,
      error
    })
  }
}

export function subscribeTurnContextFeeds(
  host: Pick<StructuredAgentSessionHost, 'subscribeTurnCompletions' | 'journalReads'>,
  turnContext: Pick<StructuredAgentSessionTurnContext, 'turnEnded' | 'turnReplied'> | undefined,
  writeNote: (
    sessionId: string,
    clientMessageId: string,
    body: AgentJournalPlainStatusItem
  ) => Promise<void>,
  writer?: TurnReceiptWriter
): { drainPendingWrites: () => Promise<void> } {
  const receipts = new Set<Promise<void>>()
  const turnItemsReader = (sessionId: string, turnId: string) => async (since: number | null) =>
    readTurnEndedItems(await host.journalReads(sessionId), turnId, since)
  const turnEnded = turnContext?.turnEnded
  if (turnEnded) {
    host.subscribeTurnCompletions({
      id: 'host-turn-context',
      emit: (event) => {
        if (event.type === 'completion') {
          const { sessionId, turnId, outcome, awaitingUser } = event.completion
          const pending = turnEnded(
            sessionId,
            turnId,
            turnItemsReader(sessionId, turnId),
            (clientMessageId, body) => writeNote(sessionId, clientMessageId, body),
            { outcome, awaitingUser }
          )
          if (pending && writer) {
            const receipt = recordTurnEdits(writer, sessionId, pending)
            receipts.add(receipt)
            void receipt.finally(() => receipts.delete(receipt))
          }
        }
      }
    })
  }
  const turnReplied = turnContext?.turnReplied
  if (turnReplied) {
    // Held ends too: a reply is final when its turn ends, even if a later turn supersedes it before its work finishes.
    host.subscribeTurnCompletions({
      id: 'host-turn-replied',
      includeHeld: true,
      emit: (event) => {
        if (event.type === 'completion') {
          const { sessionId, turnId } = event.completion
          turnReplied(sessionId, turnId, turnItemsReader(sessionId, turnId))
        }
      }
    })
  }
  return {
    drainPendingWrites: async () => {
      while (receipts.size > 0) {
        await Promise.allSettled(receipts)
      }
    }
  }
}
