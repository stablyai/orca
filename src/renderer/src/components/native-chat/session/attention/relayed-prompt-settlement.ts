import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import type { AgentJournalCursor } from '#shared/agent-session/journal/agent-session-journal-identity'
import type { AgentSessionExecutionLocation } from '#shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionStatusSummary } from '#shared/agent-session/agent-session-wire'
import type { AgentSessionPromptAttention } from '#shared/agent-session/view/agent-session-turn-completion-wire'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { isLaterCursor } from './structured-attention-cursor'

export type RelayedPromptSettlement = {
  owe: (prompt: AgentSessionPromptAttention) => void
  settle: () => void
  stop: () => void
}

/** A remote chat's prompt this desktop relayed to its phones, until the host says none is pending. */
export function createRelayedPromptSettlement(
  target: Extract<RuntimeClientTarget, { kind: 'environment' }>,
  sessionId: string
): RelayedPromptSettlement {
  // Separate sockets: settle on a live row dated after the prompt; updatedAt only rises per epoch.
  const status = getStructuredAgentSessionStatusFeed(target)
  let relayed:
    | { scope: AgentSessionExecutionLocation; raisedAt: number; journalCursor?: AgentJournalCursor }
    | undefined
  let settling = false
  // A rejected settle is retried only once the mirror holds a different row.
  let rejectedRow: AgentSessionStatusSummary | undefined
  const settle = (): void => {
    const owed = relayed
    const summary = status.getSnapshot().get(sessionId)
    if (
      settling ||
      !owed ||
      !summary ||
      summary === rejectedRow ||
      summary.status === 'attention' ||
      summary.updatedAt <= owed.raisedAt ||
      status.getSessionObservation(sessionId) !== 'live'
    ) {
      return
    }
    settling = true
    void Promise.resolve(
      window.api?.notifications?.settleStructuredPrompts?.(
        owed.scope,
        sessionId,
        toRuntimeExecutionHostId(target.environmentId),
        owed.journalCursor
      )
    )
      .then(
        () => {
          // A prompt relayed meanwhile keeps its own claim.
          if (relayed === owed) {
            relayed = undefined
          }
        },
        (error: unknown) => {
          rejectedRow = summary
          console.warn('[structured-session-attention] relayed prompt settlement failed', error)
        }
      )
      .finally(() => {
        settling = false
        // Rows that landed during the call were skipped; judge the mirror as it is now.
        settle()
      })
  }
  const stopListening = status.subscribeSession(sessionId, settle)
  return {
    owe: (prompt) => {
      const cursor = prompt.journalCursor
      const owedCursor = relayed?.journalCursor
      const journalCursor =
        cursor && (!owedCursor || isLaterCursor(cursor, owedCursor)) ? cursor : owedCursor
      relayed = {
        scope: prompt.scope,
        raisedAt: Math.max(prompt.raisedAt, relayed?.raisedAt ?? 0),
        // Bounds the settle to prompts this tab knew of, so a later one keeps its banner.
        ...(journalCursor ? { journalCursor: { ...journalCursor } } : {})
      }
    },
    settle,
    stop: () => {
      stopListening()
      relayed = undefined
    }
  }
}
