import type {
  AgentSessionPromptSuggestion,
  AgentSessionTurnActivity
} from '../../../../shared/agent-session/agent-session-wire'
import type { AgentSessionContextUsage } from '../../../../shared/agent-session/conversation-context/agent-session-context-usage'
import type { StructuredAgentSessionSinkQueue } from './structured-agent-session-event-sink-queue'

/** Where a bound sink sends what readers see but the journal never keeps. */
export type StructuredAgentSessionEphemeralTarget = {
  publishPromptSuggestion?: (suggestion: AgentSessionPromptSuggestion | null) => void
  publishContextUsage?: (contextUsage: AgentSessionContextUsage | null) => void
  /** The provider confirmed it holds this send; for this desktop's own windows only. */
  publishProviderReceived?: (clientMessageId: string) => void
  /** Whether a window that shows receipts is reading this session now. */
  hasProviderReceiptReader?: () => boolean
}

/** State readers see but the journal never keeps; a newer value replaces one still buffered. */
export function structuredAgentSessionEphemeralPublications(
  queue: Pick<StructuredAgentSessionSinkQueue, 'submit' | 'liveTarget'>
): {
  setActivity: (activity: AgentSessionTurnActivity | null) => void
  setPromptSuggestion: (suggestion: AgentSessionPromptSuggestion | null) => void
  setContextUsage: (contextUsage: AgentSessionContextUsage | null) => void
  setProviderReceived: (clientMessageId: string) => void
} {
  return {
    setActivity: (activity) => {
      queue.submit({
        bytes: Buffer.byteLength(JSON.stringify(activity), 'utf8') + 64,
        publicationKey: 'turn-activity',
        run: (bound) => bound.publish(activity)
      })
    },
    setPromptSuggestion: (suggestion) => {
      queue.submit({
        bytes: Buffer.byteLength(JSON.stringify(suggestion), 'utf8') + 64,
        publicationKey: 'prompt-suggestion',
        run: (bound) => bound.publishPromptSuggestion?.(suggestion)
      })
    },
    setContextUsage: (contextUsage) => {
      queue.submit({
        bytes: Buffer.byteLength(JSON.stringify(contextUsage), 'utf8') + 64,
        publicationKey: 'context-usage',
        run: (bound) => bound.publishContextUsage?.(contextUsage)
      })
    },
    // Keyed per send so two receipts in one buffer both go out; skipped when no window would show it.
    setProviderReceived: (clientMessageId) => {
      if (queue.liveTarget()?.hasProviderReceiptReader?.() !== true) {
        return
      }
      queue.submit({
        bytes: clientMessageId.length + 64,
        publicationKey: `provider-received:${clientMessageId}`,
        run: (bound) => bound.publishProviderReceived?.(clientMessageId)
      })
    }
  }
}
