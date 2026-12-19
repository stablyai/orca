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
): () => void {
  const unsubscribes: (() => void)[] = []
  const turnItemsReader = (sessionId: string, turnId: string) => async (since: number | null) =>
    readTurnEndedItems(await host.journalReads(sessionId), turnId, since)
  const turnEnded = turnContext?.turnEnded
  const turnRunning = turnContext?.turnRunning
  if (turnEnded || turnRunning) {
    unsubscribes.push(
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
            const { sessionId, turnId, outcome, awaitingUser } = event.completion
            turnEnded(
              sessionId,
              turnId,
              turnItemsReader(sessionId, turnId),
              (clientMessageId, body) => writeNote(sessionId, clientMessageId, body),
              { outcome, awaitingUser },
              recordBotContextKeys ? (keys) => recordBotContextKeys(sessionId, keys) : undefined
            )
          }
        }
      })
    )
  }
  const turnReplied = turnContext?.turnReplied
  if (turnReplied) {
    // Held ends too: a reply is final when its turn ends, even if a later turn supersedes it before its work finishes.
    unsubscribes.push(
      host.subscribeTurnCompletions({
        id: 'host-turn-replied',
        includeHeld: true,
        emit: (event) => {
          if (event.type === 'completion') {
            const { sessionId, turnId, outcome, awaitingUser } = event.completion
            turnReplied(sessionId, turnId, turnItemsReader(sessionId, turnId), {
              outcome,
              awaitingUser
            })
          }
        }
      })
    )
  }
  return () => {
    for (const unsubscribe of unsubscribes.splice(0)) {
      unsubscribe()
    }
  }
}
