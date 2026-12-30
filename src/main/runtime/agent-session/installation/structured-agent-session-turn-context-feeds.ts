// A host's turn ends, told to its turn context: each reply once final, each end once its work settles.
import type { AgentSessionBotContextKeys } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentJournalPlainStatusItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import {
  readTurnEndedItems,
  type StructuredAgentSessionTurnContext
} from '../../../native-chat/agent-session-wire/structured-agent-session-turn-context'

export function subscribeTurnContextFeeds(
  host: Pick<StructuredAgentSessionHost, 'subscribeTurnCompletions' | 'journalReads'>,
  turnContext:
    | Pick<StructuredAgentSessionTurnContext, 'turnEnded' | 'turnReplied' | 'turnRunning'>
    | undefined,
  writeNote: (
    sessionId: string,
    clientMessageId: string,
    body: AgentJournalPlainStatusItem
  ) => Promise<void>,
  recordBotContextKeys?: (sessionId: string, keys: AgentSessionBotContextKeys) => void
): void {
  const turnItemsReader = (sessionId: string, turnId: string) => async (since: number | null) =>
    readTurnEndedItems(await host.journalReads(sessionId), turnId, since)
  const turnEnded = turnContext?.turnEnded
  const turnRunning = turnContext?.turnRunning
  if (turnEnded || turnRunning) {
    host.subscribeTurnCompletions({
      id: 'host-turn-context',
      ...(turnRunning
        ? {
            onObserved: (sessionId, running) => {
              if (running) {
                turnRunning(sessionId)
              }
            }
          }
        : {}),
      emit: (event) => {
        if (turnEnded && event.type === 'completion') {
          const { sessionId, turnId, outcome, awaitingUser, quiet } = event.completion
          turnEnded(
            sessionId,
            turnId,
            turnItemsReader(sessionId, turnId),
            (clientMessageId, body) => writeNote(sessionId, clientMessageId, body),
            { outcome, awaitingUser, quiet },
            recordBotContextKeys ? (keys) => recordBotContextKeys(sessionId, keys) : undefined
          )
        }
      }
    })
  }
  const turnReplied = turnContext?.turnReplied
  if (turnReplied) {
    const waiting = new Map<string, { turnId: string; placed: () => void }>()
    const place = (sessionId: string): void => {
      waiting.get(sessionId)?.placed()
      waiting.delete(sessionId)
    }
    // Held ends too: a reply is final when its turn ends, even if a later turn supersedes it before its work finishes.
    host.subscribeTurnCompletions({
      id: 'host-turn-replied',
      includeHeld: true,
      onReplyWaits: (sessionId, turnId) => {
        place(sessionId)
        const { promise, resolve } = Promise.withResolvers<void>()
        waiting.set(sessionId, { turnId, placed: resolve })
        turnReplied(sessionId, turnId, turnItemsReader(sessionId, turnId), promise)
      },
      onClosed: place,
      emit: (event) => {
        if (event.type !== 'completion') {
          return
        }
        const { sessionId, turnId } = event.completion
        if (waiting.get(sessionId)?.turnId === turnId) {
          place(sessionId)
        } else {
          turnReplied(sessionId, turnId, turnItemsReader(sessionId, turnId))
        }
      }
    })
  }
}
