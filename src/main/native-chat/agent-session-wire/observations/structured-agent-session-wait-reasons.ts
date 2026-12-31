import type { AgentSessionStatusSummary } from '#shared/agent-session/agent-session-wire'
import { structuredAgentSessionAgentStatus } from '#shared/agent-session/view/structured-agent-session-agent-status'
import type { AgentStatusState } from '#shared/agent-status/contracts/agent-status-types'
import { normalizeAgentWaitReason } from '#shared/agent-status/wait-reason/agent-wait-reason'
import {
  shouldClearWaitReasonOnTransition,
  type StoredAgentWaitReason
} from '#shared/agent-status/wait-reason/agent-wait-reason-lifecycle'

const MAX_STRUCTURED_WAIT_REASONS = 1024

function summaryAgentState(
  summary: Pick<
    AgentSessionStatusSummary,
    | 'status'
    | 'turnOutcome'
    | 'stopping'
    | 'awaitsAnswer'
    | 'attentionAsksOnlyQuestions'
    | 'children'
    | 'backgroundTasks'
  >
): { state: AgentStatusState; workingMode?: 'monitoring' } {
  if (!summary.status) {
    return { state: 'done' }
  }
  const projected = structuredAgentSessionAgentStatus({
    status: summary.status,
    childWork: summary.children ?? summary.backgroundTasks,
    turnOutcome: summary.turnOutcome,
    ...(summary.stopping ? { stopping: summary.stopping } : {}),
    ...(summary.awaitsAnswer ? { awaitsAnswer: summary.awaitsAnswer } : {}),
    ...(summary.attentionAsksOnlyQuestions
      ? { attentionAsksOnlyQuestions: summary.attentionAsksOnlyQuestions }
      : {})
  })
  return {
    state: projected.state,
    ...(projected.workingMode ? { workingMode: projected.workingMode } : {})
  }
}

/** Ephemeral per-session external wait reasons for native/structured chats. */
export class StructuredSessionWaitReasons {
  private readonly bySessionId = new Map<string, StoredAgentWaitReason>()

  set(
    sessionId: string,
    reason: string | null,
    currentSummary: AgentSessionStatusSummary | undefined,
    now = Date.now()
  ): { changed: boolean; waitReason: string | null } {
    if (reason === null) {
      return { changed: this.bySessionId.delete(sessionId), waitReason: null }
    }
    const normalized = normalizeAgentWaitReason(reason)
    if (!normalized) {
      return { changed: false, waitReason: this.bySessionId.get(sessionId)?.reason ?? null }
    }
    const previous = this.bySessionId.get(sessionId)
    const state = currentSummary ? summaryAgentState(currentSummary).state : null
    const next: StoredAgentWaitReason = {
      reason: normalized,
      setAt: now,
      setInState: state,
      ...(currentSummary?.personSentAt !== undefined
        ? { personSentAt: currentSummary.personSentAt }
        : {}),
      ...(state === 'done' && currentSummary?.updatedAt !== undefined
        ? { turnEndedAt: currentSummary.updatedAt }
        : {}),
      ...(currentSummary?.toolName !== undefined
        ? { originToolName: currentSummary.toolName }
        : {}),
      ...(currentSummary?.toolInput !== undefined
        ? { originToolInput: currentSummary.toolInput }
        : {})
    }
    this.bySessionId.delete(sessionId)
    this.bySessionId.set(sessionId, next)
    if (this.bySessionId.size > MAX_STRUCTURED_WAIT_REASONS) {
      const oldest = this.bySessionId.keys().next().value
      if (oldest !== undefined) {
        this.bySessionId.delete(oldest)
      }
    }
    return { changed: previous?.reason !== normalized, waitReason: normalized }
  }

  get(sessionId: string): string | undefined {
    return this.bySessionId.get(sessionId)?.reason
  }

  /** Reconcile active wait reason against the session's newly projected summary; returns remaining reason. */
  reconcile(
    sessionId: string,
    summary: AgentSessionStatusSummary,
    options?: { replay?: boolean }
  ): string | undefined {
    const stored = this.bySessionId.get(sessionId)
    if (!stored) {
      return undefined
    }
    const { state, workingMode } = summaryAgentState(summary)
    // Skip origin tool completion when the toolName matches the shell command that set waitReason.
    const sameOriginTool =
      stored.originToolName !== undefined &&
      summary.toolName === stored.originToolName &&
      summary.toolInput === stored.originToolInput
    const clear = shouldClearWaitReasonOnTransition(stored, {
      nextState: state,
      workingMode,
      isReplay: options?.replay === true,
      sessionBoundary: !summary.status,
      personSentAt: summary.personSentAt,
      turnEndedAt: state === 'done' ? summary.updatedAt : undefined,
      toolName: sameOriginTool ? undefined : summary.toolName,
      toolInput: sameOriginTool ? undefined : summary.toolInput
    })
    if (clear) {
      this.bySessionId.delete(sessionId)
      return undefined
    }
    return stored.reason
  }

  forget(sessionId: string): boolean {
    return this.bySessionId.delete(sessionId)
  }

  clear(): void {
    this.bySessionId.clear()
  }
}
