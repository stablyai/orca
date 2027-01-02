import {
  claudeSoleAwaitedPermissionCall,
  type ClaudeToolCall
} from '#shared/agent-hook-listener/claude-tool-request-identity'
import type { HookListenerState } from '#shared/agent-hook-listener/listener-state'
import { clearClaudeAnsweredQuestionWait } from '#shared/agent-hook-listener/providers/claude/lifecycle/claude-roster-state'
import { codexRowAfterQuestionSkip } from '#shared/agent-hook-listener/providers/codex/codex-question-skip'
import { AGENT_STATUS_STALE_AFTER_MS } from '#shared/agent-status/contracts/agent-status-freshness'
import { statusHarnessOf } from '#shared/agent-status/contracts/agent-status-types'
import {
  type AgentQuestionAnsweredInferenceRequest,
  isAskUserQuestionTool
} from '#shared/agent-status/lifecycle/agent-question-answered-intent'
import { CODEX_ASYNC_QUESTION_TOOL } from '#shared/native-chat/input/questions/codex-async-question-input'
import type { AgentStatusApplier } from '../ingest/agent-status-applier'
import { isValidPaneKey } from '../panes/pane-cache-keys'
import type { EnrichedAgentHookEventPayload } from '../rows/status-row-types'

/** Settles a wait its person answered in the terminal when the agent sends no hook for the answer. */
export class QuestionAnsweredInference {
  constructor(
    private readonly state: HookListenerState,
    private readonly host: {
      restate: AgentStatusApplier['restate']
    }
  ) {}

  infer(request: AgentQuestionAnsweredInferenceRequest): boolean {
    return request.codexSkip ? this.inferCodexSkip(request) : this.inferClaudeAnswer(request)
  }

  /** Codex's skip key drops an async question in its TUI and reports nothing, so the renderer
   *  forwards the keystroke as a `codexSkip` question inference for a waiting Codex row. */
  private inferCodexSkip(request: AgentQuestionAnsweredInferenceRequest): boolean {
    if (!isValidPaneKey(request.paneKey)) {
      return false
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the server stores only enriched rows here, as the Claude inference already assumes.
    const existing = this.state.lastStatusByPaneKey.get(request.paneKey) as
      | EnrichedAgentHookEventPayload
      | undefined
    const payload = existing?.payload
    // Codex keeps emitting hooks behind an open question and a skip may follow a skip, so the
    // row's clock is no baseline; the prompt still fences a keystroke from a later turn.
    if (
      !existing ||
      existing.providerSessionOnly ||
      existing.restoredUnconfirmed ||
      payload?.agentType !== 'codex' ||
      payload.toolName !== CODEX_ASYNC_QUESTION_TOOL ||
      payload.state !== 'waiting' ||
      payload.prompt !== request.baselinePrompt ||
      Date.now() - existing.receivedAt > AGENT_STATUS_STALE_AFTER_MS
    ) {
      return false
    }
    const row = codexRowAfterQuestionSkip(this.state, existing)
    return row !== null && this.host.restate(row) !== undefined
  }

  /** Claude can omit the final hook after AskUserQuestion is answered or dismissed, and sends none
   *  between a permission approval and the approved tool finishing. */
  private inferClaudeAnswer(request: AgentQuestionAnsweredInferenceRequest): boolean {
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
    if (statusHarnessOf(payload) !== 'claude' || payload.state !== 'waiting' || !answersWait) {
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
    const inferred = this.restateAnsweredWait(
      existing,
      payload,
      restored,
      request.claudePermissionApproval === true
    )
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
    restored: ReturnType<typeof clearClaudeAnsweredQuestionWait>,
    settlesPermission: boolean
  ): EnrichedAgentHookEventPayload | undefined {
    return this.host.restate(
      {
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
          ...(payload.harness ? { harness: payload.harness } : {}),
          ...(restored.state === 'done' && restored.interrupted ? { interrupted: true } : {}),
          ...(restored.turnCompletedAt !== undefined
            ? { turnCompletedAt: restored.turnCompletedAt }
            : {}),
          ...(payload.subagents ? { subagents: payload.subagents } : {}),
          mainAgent: restored.mainAgent
        }
      },
      settlesPermission
    )
  }
}
