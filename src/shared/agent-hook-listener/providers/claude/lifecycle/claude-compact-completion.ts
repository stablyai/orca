// PreCompact alone also occurs on aborted compact, so it cannot mark working (STA-2915/STA-4613). Only manual PostCompact clears the pane; auto resumes a turn that emits Stop.

// PreCompact alone also occurs on aborted compact, so it cannot mark working (STA-2915/STA-4613). Only manual PostCompact clears the pane; auto resumes a turn that emits Stop.
import type { AgentProviderSessionMetadata } from '../../../../agent-session/lifecycle/agent-session-resume'
import { agentProviderSessionsEqual } from '../../../../agent-session/lifecycle/resume/agent-provider-session-equality'
import type { AgentHookSource } from '../../../transport/agent-hook-relay'

export type ClaudeCompactCompletionOwner = {
  source?: AgentHookSource
  connectionId: string | null
  providerSession?: AgentProviderSessionMetadata
  restoredUnconfirmed?: true
  payload: { agentType?: string }
}

export type ClaudeCompactCompletionIncoming = {
  source?: AgentHookSource
  connectionId: string | null
  providerPromptId?: string
  providerSession?: AgentProviderSessionMetadata
}

/** Reject completion without a prompt ID: ownership and duplicate suppression both require it. */
export function canAcceptClaudeCompactCompletion(
  previous: ClaudeCompactCompletionOwner | undefined,
  incoming: ClaudeCompactCompletionIncoming
): boolean {
  if (incoming.source !== 'claude' || incoming.providerPromptId === undefined) {
    return false
  }
  // Compact clears existing rows; never resurrect a retired pane. Hydrated stuck rows instead carry restoredUnconfirmed.
  if (previous === undefined) {
    return false
  }
  if (previous.source !== 'claude' || previous.payload.agentType !== 'claude') {
    return false
  }
  if (previous.restoredUnconfirmed) {
    // Hydrated connection IDs are stale; only a recorded provider session may contradict the live event.
    return (
      previous.providerSession === undefined ||
      agentProviderSessionsEqual('claude', previous.providerSession, incoming.providerSession)
    )
  }
  return (
    previous.connectionId === incoming.connectionId &&
    agentProviderSessionsEqual('claude', previous.providerSession, incoming.providerSession)
  )
}

/** Remember applied compact completions so relay duplicates cannot refresh rows repeatedly. */
export function isClaudeCompactCompletionConsumed(
  consumedByPaneKey: Map<string, string>,
  paneKey: string,
  providerPromptId: string | undefined
): boolean {
  return providerPromptId !== undefined && consumedByPaneKey.get(paneKey) === providerPromptId
}

export function markClaudeCompactCompletionConsumed(
  consumedByPaneKey: Map<string, string>,
  paneKey: string,
  providerPromptId: string | undefined
): void {
  if (providerPromptId !== undefined) {
    consumedByPaneKey.set(paneKey, providerPromptId)
  }
}

/** Old relays strip compactTrigger but map manual to done and auto to working. Infer only the trigger from state; still enforce ownership. */
export function resolveLegacyCompactTrigger(
  compactTrigger: 'manual' | 'auto' | undefined,
  payloadState: string
): 'manual' | 'auto' | undefined {
  if (compactTrigger !== undefined) {
    return compactTrigger
  }
  return payloadState === 'done' ? 'manual' : undefined
}

/** Reads and validates Claude's compact trigger; returns null for malformed PreCompact/PostCompact hooks. */
export function readClaudeCompactTrigger(
  source: AgentHookSource,
  eventName: unknown,
  hookPayload: Record<string, unknown>
): 'manual' | 'auto' | undefined | null {
  if (source !== 'claude' || (eventName !== 'PreCompact' && eventName !== 'PostCompact')) {
    return undefined
  }
  return hookPayload.trigger === 'manual' || hookPayload.trigger === 'auto'
    ? hookPayload.trigger
    : null
}

/** Admits a local manual PostCompact, consuming its prompt slot and retaining the summarized prompt label. */
export function admitLocalClaudeCompactCompletion(
  state: {
    claudeConsumedCompactPromptIdByPaneKey: Map<string, string>
    lastPromptByPaneKey: Map<string, string>
  },
  source: AgentHookSource,
  eventName: unknown,
  compactTrigger: 'manual' | 'auto' | undefined,
  paneKey: string,
  previousStatus: (ClaudeCompactCompletionOwner & { payload: { prompt?: string } }) | undefined,
  providerPromptId: string | undefined,
  providerSession: AgentProviderSessionMetadata | undefined,
  deferOwnershipToClient: boolean
): boolean {
  if (source !== 'claude' || eventName !== 'PostCompact' || compactTrigger !== 'manual') {
    return true
  }
  if (!deferOwnershipToClient) {
    if (
      isClaudeCompactCompletionConsumed(
        state.claudeConsumedCompactPromptIdByPaneKey,
        paneKey,
        providerPromptId
      ) ||
      !canAcceptClaudeCompactCompletion(previousStatus, {
        source: 'claude',
        connectionId: null,
        providerPromptId,
        providerSession
      })
    ) {
      return false
    }
    markClaudeCompactCompletionConsumed(
      state.claudeConsumedCompactPromptIdByPaneKey,
      paneKey,
      providerPromptId
    )
  }
  if (previousStatus?.payload.prompt && !state.lastPromptByPaneKey.has(paneKey)) {
    state.lastPromptByPaneKey.set(paneKey, previousStatus.payload.prompt)
  }
  return true
}
