import { randomUUID } from 'node:crypto'
import type { AgentSessionStatusSummary } from '#shared/agent-session/agent-session-wire'
import type { AgentSessionTurnCompletionEvent } from '#shared/agent-session/view/agent-session-turn-completion-wire'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import {
  isRestoredLineage,
  type AgentStatusOrchestrationContext
} from '#shared/agent-status/contracts/agent-status-types'
import {
  OUTBOUND_AGENT_EVENT_SUMMARIES,
  type OutboundAgentEvent,
  type OutboundAgentEventType
} from '#shared/outbound-webhooks/outbound-webhook-types'
import { notifyRuntimeListeners } from '../runtime-listener-delivery'

const MAX_RECENT_DEDUP_KEYS = 2_000

export type AgentLifecycleEventListener = (event: OutboundAgentEvent) => void

export type TerminalLifecycleInput = {
  hostId: string
  paneKey: string
  workspaceId?: string
  terminalHandle?: string
  row: AgentStatusIpcPayload
  orchestration?: AgentStatusOrchestrationContext
}

export type StructuredTurnLifecycleInput = {
  hostId: string
  event: AgentSessionTurnCompletionEvent
  summary: AgentSessionStatusSummary | null
  workspaceId?: string
  orchestration?: AgentStatusOrchestrationContext
}

function classifyTerminalAttention(row: AgentStatusIpcPayload): OutboundAgentEventType {
  // Real producer signals: AskUserQuestion marks a question; interactivePrompt marks a permission/approval prompt.
  // Do not classify every `blocked` row as approval because authentication blocks also use `blocked`.
  if (row.toolName === 'AskUserQuestion') {
    return 'agent.question'
  }
  if (row.interactivePrompt) {
    return 'agent.approval_required'
  }
  return 'agent.attention_required'
}

function mapTerminalEventType(row: AgentStatusIpcPayload): {
  type: OutboundAgentEventType
  state: string
  outcome?: string
  isAttention: boolean
} | null {
  // Check aggregate waiting/blocked state first: a child agent requesting input can coexist with a working or done lead.
  if (row.state === 'waiting' || row.state === 'blocked') {
    return {
      type: classifyTerminalAttention(row),
      state: row.state,
      isAttention: true
    }
  }
  const mainState = row.mainAgent?.state ?? row.state
  if (mainState === 'waiting' || mainState === 'blocked') {
    return {
      type: classifyTerminalAttention(row),
      state: mainState,
      isAttention: true
    }
  }
  if (mainState === 'done') {
    const outcome = row.mainAgent?.outcome
    if (outcome === 'success') {
      return { type: 'agent.completed', state: 'done', outcome, isAttention: false }
    }
    if (outcome === 'failure' || outcome === 'interruption') {
      return { type: 'agent.failed', state: 'done', outcome, isAttention: false }
    }
    if (outcome === 'cancellation') {
      return { type: 'agent.cancelled', state: 'done', outcome, isAttention: false }
    }
    if (outcome === 'superseded' || outcome === 'unconfirmed') {
      return null
    }
    // TerminalAgentTurnNews already filtered out non-turn rests; a plain `done` row without a
    // provider outcome (e.g. Kimi Stop) is a finished turn, unless marked interrupted (user cancellation).
    if (row.interrupted) {
      return { type: 'agent.cancelled', state: 'done', outcome: 'cancellation', isAttention: false }
    }
    return { type: 'agent.completed', state: 'done', isAttention: false }
  }
  return null
}

function mapStructuredEvent(
  event: AgentSessionTurnCompletionEvent,
  summary: AgentSessionStatusSummary | null
): {
  type: OutboundAgentEventType
  state: string
  outcome?: string
  dedupKey: string
  sessionId: string
} | null {
  if (event.type === 'end') {
    return null
  }
  if (event.type === 'prompt') {
    const { prompt } = event
    // Orca's turn completion feed sets asksOnlyQuestions when every pending prompt is a question;
    // a sole/live non-question prompt edge represents an approval request.
    const type: OutboundAgentEventType = prompt.asksOnlyQuestions
      ? 'agent.question'
      : 'agent.approval_required'
    return {
      type,
      state: summary?.status ?? 'attention',
      dedupKey: `chat:prompt:${prompt.scope.executionHostId}:${prompt.sessionId}:${prompt.promptId}`,
      sessionId: prompt.sessionId
    }
  }
  const { completion } = event
  if (completion.awaitingUser) {
    const type: OutboundAgentEventType = completion.asksOnlyQuestions
      ? 'agent.question'
      : 'agent.approval_required'
    return {
      type,
      state: summary?.status ?? 'attention',
      dedupKey: `chat:await:${completion.scope.executionHostId}:${completion.sessionId}:${completion.turnId}`,
      sessionId: completion.sessionId
    }
  }
  if (completion.outcome === 'success') {
    return {
      type: 'agent.completed',
      state: 'done',
      outcome: 'success',
      dedupKey: `chat:turn:${completion.scope.executionHostId}:${completion.sessionId}:${completion.turnId}:success`,
      sessionId: completion.sessionId
    }
  }
  if (completion.outcome === 'failure') {
    return {
      type: 'agent.failed',
      state: 'done',
      outcome: completion.outcome,
      dedupKey: `chat:turn:${completion.scope.executionHostId}:${completion.sessionId}:${completion.turnId}:${completion.outcome}`,
      sessionId: completion.sessionId
    }
  }
  if (completion.outcome === 'cancellation') {
    return {
      type: 'agent.cancelled',
      state: 'done',
      outcome: 'cancellation',
      dedupKey: `chat:turn:${completion.scope.executionHostId}:${completion.sessionId}:${completion.turnId}:cancellation`,
      sessionId: completion.sessionId
    }
  }
  // Suppress superseded or unrecognized outcomes.
  return null
}

/** Unified, deduplicated publisher for provider-independent agent lifecycle events across terminal and structured chat surfaces. */
export class AgentLifecyclePublisher {
  private readonly listeners = new Set<AgentLifecycleEventListener>()
  private readonly seenKeys = new Set<string>()
  private readonly now: () => number

  constructor(now: () => number = Date.now) {
    this.now = now
  }

  subscribe(listener: AgentLifecycleEventListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  publishTerminalNews(input: TerminalLifecycleInput): OutboundAgentEvent | null {
    const mapped = mapTerminalEventType(input.row)
    if (!mapped) {
      return null
    }
    // Attention rows (e.g. Kimi) stamp `row.stateStartedAt` without `mainAgent` or `turnCompletedAt`.
    const boundary = mapped.isAttention
      ? (input.row.stateStartedAt ?? input.row.mainAgent?.stateStartedAt ?? 0)
      : (input.row.mainAgent?.stateStartedAt ??
        input.row.turnCompletedAt ??
        input.row.stateStartedAt ??
        0)
    const dedupKey = `terminal:${input.hostId}:${input.paneKey}:${mapped.type}:${boundary}`
    if (!this.claimDedupKey(dedupKey)) {
      return null
    }
    const event = this.buildEvent({
      type: mapped.type,
      source: 'terminal',
      hostId: input.hostId,
      workspaceId: input.workspaceId,
      terminalHandle: input.terminalHandle,
      agent: input.row.agentType ?? undefined,
      state: mapped.state,
      outcome: mapped.outcome,
      orchestration: input.orchestration
    })
    this.emit(event)
    return event
  }

  publishStructuredTurnEvent(input: StructuredTurnLifecycleInput): OutboundAgentEvent | null {
    const mapped = mapStructuredEvent(input.event, input.summary)
    if (!mapped) {
      return null
    }
    if (!this.claimDedupKey(mapped.dedupKey)) {
      return null
    }
    const event = this.buildEvent({
      type: mapped.type,
      source: 'chat',
      hostId: input.hostId,
      workspaceId: input.workspaceId,
      sessionId: mapped.sessionId,
      agent: input.summary?.agent ?? undefined,
      state: mapped.state,
      outcome: mapped.outcome,
      orchestration: input.orchestration
    })
    this.emit(event)
    return event
  }

  private buildEvent(args: {
    type: OutboundAgentEventType
    source: 'terminal' | 'chat'
    hostId: string
    workspaceId?: string
    sessionId?: string
    terminalHandle?: string
    agent?: string
    state: string
    outcome?: string
    orchestration?: AgentStatusOrchestrationContext
  }): OutboundAgentEvent {
    const orch =
      args.orchestration && !isRestoredLineage(args.orchestration) ? args.orchestration : undefined
    return {
      schemaVersion: 1,
      eventId: `evt_${randomUUID().replace(/-/g, '')}`,
      timestamp: new Date(this.now()).toISOString(),
      type: args.type,
      source: args.source,
      hostId: args.hostId,
      ...(args.workspaceId ? { workspaceId: args.workspaceId } : {}),
      ...(args.sessionId ? { sessionId: args.sessionId } : {}),
      ...(args.terminalHandle ? { terminalHandle: args.terminalHandle } : {}),
      ...(args.agent ? { agent: args.agent } : {}),
      state: args.state,
      ...(args.outcome ? { outcome: args.outcome } : {}),
      ...(orch?.orchestrationRunId ? { runId: orch.orchestrationRunId } : {}),
      ...(orch?.taskId ? { taskId: orch.taskId } : {}),
      ...(orch?.dispatchId ? { dispatchId: orch.dispatchId } : {}),
      summary: OUTBOUND_AGENT_EVENT_SUMMARIES[args.type]
    }
  }

  private claimDedupKey(key: string): boolean {
    if (this.seenKeys.has(key)) {
      return false
    }
    this.seenKeys.add(key)
    if (this.seenKeys.size > MAX_RECENT_DEDUP_KEYS) {
      const oldest = this.seenKeys.values().next().value
      if (oldest !== undefined) {
        this.seenKeys.delete(oldest)
      }
    }
    return true
  }

  private emit(event: OutboundAgentEvent): void {
    notifyRuntimeListeners(this.listeners, (listener) => listener(event), 'agent lifecycle event')
  }
}
