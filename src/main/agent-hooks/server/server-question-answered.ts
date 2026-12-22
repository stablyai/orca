import { clearClaudeAnsweredQuestionWait } from '../../../shared/agent-hook-listener/providers/claude/lifecycle/claude-roster-state'
import {
  claudeSoleAwaitedPermissionCall,
  type ClaudeToolCall
} from '../../../shared/agent-hook-listener/claude-tool-request-identity'

import {
  isAskUserQuestionTool,
  type AgentQuestionAnsweredInferenceRequest
} from '../../../shared/agent-status/lifecycle/agent-question-answered-intent'
import { AGENT_STATUS_STALE_AFTER_MS } from '../../../shared/agent-status/contracts/agent-status-freshness'

import type { EnrichedAgentHookEventPayload } from './server-types'
import { isValidPaneKey } from './server-status-identity'
import { AgentHookServerRowOwnership } from './server-row-ownership'

export abstract class AgentHookServerQuestionAnswered extends AgentHookServerRowOwnership {
  /** Claude can omit the final hook after AskUserQuestion is answered or dismissed, and sends none
   *  between a permission approval and the approved tool finishing. */
  inferQuestionAnswered(request: AgentQuestionAnsweredInferenceRequest): boolean {
    if (!isValidPaneKey(request.paneKey)) {
      return false
    }
    const existing = this.state.lastStatusByPaneKey.get(request.paneKey) as
      | EnrichedAgentHookEventPayload
      | undefined
    if (!existing) {
      return false
    }
    // Restored waits need live confirmation before inference can clear them.
    if (existing.restoredUnconfirmed) {
      return false
    }
    const payload = existing.payload
    // AskUserQuestion clears on any answer; a permission wait clears only on an explicit Yes, since a
    // No ends the turn with no hook. Elicitations report their own result, so neither applies there.
    const approvedCall =
      request.claudePermissionApproval === true ? this.claudeApprovedPermission(existing) : null
    const answersWait =
      request.claudePermissionApproval === true
        ? approvedCall !== null
        : isAskUserQuestionTool(payload.toolName)
    if (payload.agentType !== 'claude' || payload.state !== 'waiting' || !answersWait) {
      return false
    }
    if (
      payload.agentType !== request.baselineAgentType ||
      payload.prompt !== request.baselinePrompt ||
      existing.receivedAt !== request.baselineUpdatedAt ||
      existing.stateStartedAt !== request.baselineStateStartedAt ||
      Date.now() - (existing.evidenceObservedAt ?? existing.receivedAt) >
        AGENT_STATUS_STALE_AFTER_MS
    ) {
      return false
    }
    // Update the producer too so later child hooks cannot resurrect the answered question.
    const restored = clearClaudeAnsweredQuestionWait(this.state, existing.paneKey)
    // The permission hold exists to refuse unrelated working hooks; this restatement is the answer itself.
    this.settlingClaudePermission = request.claudePermissionApproval === true
    let inferred: EnrichedAgentHookEventPayload | undefined
    try {
      inferred = this.restateAnsweredWait(existing, payload, restored)
    } finally {
      // A refused restatement never reaches the update that consumes the flag; never let it reach a real hook.
      this.settlingClaudePermission = false
    }
    if (!inferred) {
      return false
    }
    if (approvedCall && approvedCall !== 'relayed') {
      // Settled for batch bookkeeping too; the call's own Post* still retires it.
      delete approvedCall.awaitingUser
    }
    console.debug('[agent-hooks] inferred resolved question status', {
      paneKey: inferred.paneKey,
      state: inferred.payload.state
    })
    return true
  }

  /** What a Yes settles. Local panes read the producer, since a sibling child's hook restates the
   *  wait under its own hook name and a second queued dialog survives the first Yes. A relayed
   *  pane's producer lives on its host, so only the row's own PermissionRequest can vouch there. */
  private claudeApprovedPermission(
    existing: EnrichedAgentHookEventPayload
  ): ClaudeToolCall | 'relayed' | null {
    if (existing.connectionId) {
      return existing.hookEventName === 'PermissionRequest' &&
        !isAskUserQuestionTool(existing.payload.toolName)
        ? 'relayed'
        : null
    }
    return claudeSoleAwaitedPermissionCall(this.state, existing.paneKey)
  }

  private restateAnsweredWait(
    existing: EnrichedAgentHookEventPayload,
    payload: EnrichedAgentHookEventPayload['payload'],
    restored: ReturnType<typeof clearClaudeAnsweredQuestionWait>
  ): EnrichedAgentHookEventPayload | undefined {
    return this.applyRestatedStatus({
      paneKey: existing.paneKey,
      tabId: existing.tabId,
      worktreeId: existing.worktreeId,
      connectionId: existing.connectionId,
      providerSession: existing.providerSession,
      launchToken: existing.launchToken,
      hostTurnRevision: existing.hostTurnRevision,
      source: existing.source,
      payload: {
        state: restored.state,
        claudeTaskWakeupPending:
          restored.state !== 'done'
            ? existing.connectionId
              ? payload.claudeTaskWakeupPending
              : restored.claudeTaskWakeupPending
            : undefined,
        ...(restored.workingMode ? { workingMode: restored.workingMode } : {}),
        ...(restored.passiveWaitReason ? { passiveWaitReason: restored.passiveWaitReason } : {}),
        prompt: payload.prompt,
        agentType: payload.agentType,
        ...(restored.state === 'done' && restored.interrupted ? { interrupted: true } : {}),
        ...(restored.turnCompletedAt !== undefined
          ? { turnCompletedAt: restored.turnCompletedAt }
          : {}),
        ...(payload.subagents ? { subagents: payload.subagents } : {}),
        mainAgent: restored.mainAgent
      }
    })
  }
}
