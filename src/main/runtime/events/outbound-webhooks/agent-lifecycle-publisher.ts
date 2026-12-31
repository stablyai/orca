import { randomUUID } from 'node:crypto'
import type { AgentSessionStatusSummary } from '#shared/agent-session/agent-session-wire'
import type { AgentSessionTurnCompletionEvent } from '#shared/agent-session/view/agent-session-turn-completion-wire'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { agentMainAgentVerdict } from '#shared/agent-status/lifecycle/agent-main-agent-verdict'
import {
  AGENT_JOURNAL_TURN_OUTCOMES,
  isAgentTurnOutcome
} from '#shared/agent-status/lifecycle/agent-turn-outcome'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import {
  classifyTerminalPendingPrompt,
  type TerminalPendingPromptKind
} from '#shared/notifications/agent-turn-notification-fields'
import {
  parseValidWt2Identity,
  SAFE_OUTBOUND_FOLDER_KEY_RE
} from '#shared/outbound-webhooks/outbound-webhook-filters'
import {
  OUTBOUND_AGENT_EVENT_SUMMARIES,
  type OutboundAgentEvent,
  type OutboundAgentEventType
} from '#shared/outbound-webhooks/outbound-webhook-types'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity,
  isWorktreeHostIdentity
} from '#shared/worktree/host-qualified-identity'
import { worktreeMetaIdentityKey } from '#shared/worktree/identity'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { ActiveOrchestrationCorrelation } from '../../orchestration/workers/chat-worker-dispatches'
import { notifyRuntimeListeners } from '../runtime-listener-delivery'

export type AgentLifecycleEventListener = (event: OutboundAgentEvent) => void

export type TerminalLifecycleInput = {
  hostId: string
  executionHostId?: string
  workspaceId?: string
  terminalHandle?: string
  row: AgentStatusIpcPayload
  orchestration?: ActiveOrchestrationCorrelation
}

export type StructuredTurnLifecycleInput = {
  hostId: string
  executionHostId?: string
  event: AgentSessionTurnCompletionEvent
  summary: AgentSessionStatusSummary | null
  workspaceId?: string
  orchestration?: ActiveOrchestrationCorrelation
}

function matchesWt2Host(identity: string, executionHostId?: string): boolean {
  const parsed = parseValidWt2Identity(identity)
  if (!parsed) {
    return false
  }
  return !executionHostId || parsed.host === executionHostId
}

/** Keeps only canonical opaque workspace references (`wt2:<host>:<instance>` or path-free `folder:<id>`), rejecting malformed or host-mismatched IDs. */
export function sanitizeOutboundWorkspaceId(
  candidate: string | undefined,
  stableIdentityKey?: string,
  executionHostId?: string
): string | undefined {
  if (stableIdentityKey && matchesWt2Host(stableIdentityKey, executionHostId)) {
    return stableIdentityKey
  }
  if (!candidate) {
    return undefined
  }
  if (matchesWt2Host(candidate, executionHostId)) {
    return candidate
  }
  if (isWorktreeHostIdentity(candidate)) {
    const qualifiedHost = getExecutionHostIdFromWorktreeHostIdentity(candidate)
    if (executionHostId && qualifiedHost !== executionHostId) {
      return undefined
    }
    const inner = getWorktreeIdFromHostIdentity(candidate)
    const parsedInner = parseWorkspaceKey(inner)
    return parsedInner?.type === 'folder' && SAFE_OUTBOUND_FOLDER_KEY_RE.test(inner)
      ? inner
      : undefined
  }
  const parsed = parseWorkspaceKey(candidate)
  return parsed?.type === 'folder' && SAFE_OUTBOUND_FOLDER_KEY_RE.test(candidate)
    ? candidate
    : undefined
}

/** Read-only host-scoped workspace resolution shared by terminal and chat observers: never migrates metadata or falls back across hosts. */
export function resolveOutboundWorkspaceLocation(args: {
  store: Pick<RuntimeStore, 'peekWorktreeMetaForHost'> | null | undefined
  rawWorkspaceId: string
  executionHostId: ExecutionHostId
}): { executionHostId: ExecutionHostId; workspaceId?: string } {
  const { store, rawWorkspaceId, executionHostId } = args
  if (
    parseWorkspaceKey(rawWorkspaceId)?.type === 'folder' ||
    isWorktreeHostIdentity(rawWorkspaceId)
  ) {
    return {
      executionHostId,
      workspaceId: sanitizeOutboundWorkspaceId(rawWorkspaceId, undefined, executionHostId)
    }
  }
  const meta = store?.peekWorktreeMetaForHost?.(rawWorkspaceId, executionHostId)
  // Require explicit matching execution host so a remote event can never inherit local metadata.
  const identityKey =
    meta && meta.hostId === executionHostId
      ? worktreeMetaIdentityKey(rawWorkspaceId, meta)
      : undefined
  return {
    executionHostId,
    workspaceId: sanitizeOutboundWorkspaceId(rawWorkspaceId, identityKey, executionHostId)
  }
}

function attentionEventForPromptKind(kind: TerminalPendingPromptKind): OutboundAgentEventType {
  switch (kind) {
    case 'question':
      return 'agent.question'
    case 'approval':
      return 'agent.approval_required'
    case 'attention':
      return 'agent.attention_required'
  }
}

function mapTerminalEvent(row: AgentStatusIpcPayload): {
  type: OutboundAgentEventType
  state: string
  outcome?: string
} | null {
  // Check aggregate wait first: a child requesting input can coexist with a working or finished lead.
  const aggregatePrompt = classifyTerminalPendingPrompt(row)
  if (aggregatePrompt) {
    return { type: attentionEventForPromptKind(aggregatePrompt), state: row.state }
  }
  const mainState = row.mainAgent?.state ?? row.state
  if (mainState === 'waiting' || mainState === 'blocked') {
    const mainPrompt = classifyTerminalPendingPrompt({ ...row, state: mainState }) ?? 'attention'
    return { type: attentionEventForPromptKind(mainPrompt), state: mainState }
  }
  if (mainState !== 'done') {
    return null
  }
  const rawOutcome = row.mainAgent?.outcome
  // Suppress unrecognized future-host outcomes instead of guessing completion.
  if (rawOutcome !== undefined && !isAgentTurnOutcome(rawOutcome)) {
    return null
  }
  const verdict = agentMainAgentVerdict(row)
  switch (verdict) {
    case 'success':
      return { type: 'agent.completed', state: 'done', outcome: 'success' }
    case 'failure':
    case 'interruption':
      return { type: 'agent.failed', state: 'done', outcome: verdict }
    case 'cancellation':
      return { type: 'agent.cancelled', state: 'done', outcome: 'cancellation' }
    case 'superseded':
    case 'unconfirmed':
      return null
    case null:
      // TerminalAgentTurnNews already filtered rests; a plain `done` without provider outcome is a finished turn.
      return row.state === 'done' ? { type: 'agent.completed', state: 'done' } : null
  }
}

function mapStructuredEvent(
  event: AgentSessionTurnCompletionEvent,
  summary: AgentSessionStatusSummary | null
): {
  type: OutboundAgentEventType
  state: string
  outcome?: string
  sessionId: string
} | null {
  if (event.type === 'end') {
    return null
  }
  if (event.type === 'prompt') {
    const { prompt } = event
    const type: OutboundAgentEventType =
      prompt.promptKind === 'question'
        ? 'agent.question'
        : prompt.promptKind === 'approval'
          ? 'agent.approval_required'
          : prompt.asksOnlyQuestions
            ? 'agent.question'
            : 'agent.attention_required'
    return {
      type,
      state: summary?.status ?? 'attention',
      sessionId: prompt.sessionId
    }
  }
  const { completion } = event
  // Emit terminal webhook lifecycle events for all settled turns (including alert-quiet bot turns);
  // suppress only superseded and unrecognized outcomes, and keep clean awaitingUser completions as prompt events.
  if (!AGENT_JOURNAL_TURN_OUTCOMES.includes(completion.outcome)) {
    return null
  }
  if (completion.awaitingUser === true && completion.outcome === 'success') {
    return {
      type: completion.asksOnlyQuestions ? 'agent.question' : 'agent.attention_required',
      state: summary?.status ?? 'attention',
      sessionId: completion.sessionId
    }
  }
  switch (completion.outcome) {
    case 'success':
      return {
        type: 'agent.completed',
        state: 'done',
        outcome: 'success',
        sessionId: completion.sessionId
      }
    case 'failure':
      return {
        type: 'agent.failed',
        state: 'done',
        outcome: 'failure',
        sessionId: completion.sessionId
      }
    case 'cancellation':
      return {
        type: 'agent.cancelled',
        state: 'done',
        outcome: 'cancellation',
        sessionId: completion.sessionId
      }
    case 'superseded':
      return null
  }
}

/** Provider-independent publisher for agent lifecycle events across terminal and structured chat surfaces.
 *  Turn/prompt deduplication stays with the upstream feeds so re-run requests are never swallowed. */
export class AgentLifecyclePublisher {
  private readonly listeners = new Set<AgentLifecycleEventListener>()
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
    const mapped = mapTerminalEvent(input.row)
    if (!mapped) {
      return null
    }
    const event = this.buildEvent({
      type: mapped.type,
      source: 'terminal',
      hostId: input.hostId,
      executionHostId: input.executionHostId,
      workspaceId: sanitizeOutboundWorkspaceId(input.workspaceId, undefined, input.executionHostId),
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
    const event = this.buildEvent({
      type: mapped.type,
      source: 'chat',
      hostId: input.hostId,
      executionHostId: input.executionHostId,
      workspaceId: sanitizeOutboundWorkspaceId(input.workspaceId, undefined, input.executionHostId),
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
    executionHostId?: string
    workspaceId?: string
    sessionId?: string
    terminalHandle?: string
    agent?: string
    state: string
    outcome?: string
    orchestration?: ActiveOrchestrationCorrelation
  }): OutboundAgentEvent {
    return {
      schemaVersion: 1,
      eventId: `evt_${randomUUID().replace(/-/g, '')}`,
      timestamp: new Date(this.now()).toISOString(),
      type: args.type,
      source: args.source,
      hostId: args.hostId,
      ...(args.executionHostId ? { executionHostId: args.executionHostId } : {}),
      ...(args.workspaceId ? { workspaceId: args.workspaceId } : {}),
      ...(args.sessionId ? { sessionId: args.sessionId } : {}),
      ...(args.terminalHandle ? { terminalHandle: args.terminalHandle } : {}),
      ...(args.agent ? { agent: args.agent } : {}),
      state: args.state,
      ...(args.outcome ? { outcome: args.outcome } : {}),
      ...(args.orchestration?.runId ? { runId: args.orchestration.runId } : {}),
      ...(args.orchestration?.taskId ? { taskId: args.orchestration.taskId } : {}),
      ...(args.orchestration?.dispatchId ? { dispatchId: args.orchestration.dispatchId } : {}),
      summary: OUTBOUND_AGENT_EVENT_SUMMARIES[args.type]
    }
  }

  private emit(event: OutboundAgentEvent): void {
    notifyRuntimeListeners(this.listeners, (listener) => listener(event), 'agent lifecycle event')
  }
}
