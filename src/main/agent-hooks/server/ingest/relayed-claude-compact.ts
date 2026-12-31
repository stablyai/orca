import type { AgentHookEventPayload } from '#shared/agent-hook-listener/listener-event'
import {
  canAcceptClaudeCompactCompletion,
  isClaudeCompactCompletionConsumed,
  markClaudeCompactCompletionConsumed,
  resolveLegacyCompactTrigger
} from '#shared/agent-hook-listener/providers/claude/lifecycle/claude-compact-completion'
import type { ParsedAgentStatusPayload } from '#shared/agent-status/contracts/agent-status-types'

/** What a relayed hook around a Claude compact states: the payload to show, or undefined when it proves
 *  no completed compact of the pane's own turn. */
export function settleRelayedClaudeCompact(
  payload: ParsedAgentStatusPayload,
  hook: Pick<
    AgentHookEventPayload,
    | 'paneKey'
    | 'connectionId'
    | 'hookEventName'
    | 'source'
    | 'providerPromptId'
    | 'providerSession'
    | 'compactTrigger'
  >,
  previous: AgentHookEventPayload | undefined,
  consumedPromptIds: Parameters<typeof isClaudeCompactCompletionConsumed>[0]
): ParsedAgentStatusPayload | undefined {
  const { paneKey, connectionId, hookEventName, source, providerPromptId, providerSession } = hook
  let stated = payload
  let acceptedCompactCompletion = false
  if (hookEventName === 'PreCompact' || hookEventName === 'PostCompact') {
    // PreCompact alone proves no completed compact, including on older peers.
    if (hookEventName === 'PreCompact' || source !== 'claude') {
      return undefined
    }
    // Older relays omit the trigger; their state supplies it without bypassing ownership.
    const effectiveTrigger = resolveLegacyCompactTrigger(hook.compactTrigger, stated.state)
    // Older relays map auto-compaction to working; it resumes the existing turn and must not mint new work.
    if (effectiveTrigger !== 'manual' || stated.agentType !== source) {
      return undefined
    }
    if (
      isClaudeCompactCompletionConsumed(consumedPromptIds, paneKey, providerPromptId) ||
      !canAcceptClaudeCompactCompletion(previous, {
        source,
        connectionId,
        providerPromptId,
        providerSession
      })
    ) {
      return undefined
    }
    markClaudeCompactCompletionConsumed(consumedPromptIds, paneKey, providerPromptId)
    // Older relays omit the boundary flag; stamp it so compact completion stays silent.
    if (stated.sessionBoundary !== true) {
      stated = { ...stated, sessionBoundary: true }
    }
    acceptedCompactCompletion = true
  }
  // Accepted compact completions retain the summarized turn label, including trigger-stripped replays.
  if (
    source === 'claude' &&
    (hook.compactTrigger !== undefined || acceptedCompactCompletion) &&
    stated.prompt.length === 0 &&
    previous?.payload.prompt
  ) {
    stated = { ...stated, prompt: previous.payload.prompt }
  }
  return stated
}
