import type {
  ClaudeToolCall,
  ClaudeToolRequest
} from '#shared/agent-hook-listener/claude-tool-request-identity'
import type { AgentHookEventPayload } from '#shared/agent-hook-listener/listener-event'
import type { HookListenerState } from '#shared/agent-hook-listener/listener-state'
import { resumeClaudePermissionWait } from '#shared/agent-hook-listener/providers/claude/lifecycle/claude-tool-request-wait'
import { isClaudePluginToolUseId } from '#shared/agent-hook-listener/providers/claude/lifecycle/claude-tool-events'
import { isAskUserQuestionTool } from '#shared/agent-status/lifecycle/agent-question-answered-intent'
import { PROMPT_ATTENTION_HOLD_MS } from '#shared/agent-status/lifecycle/prompt-attention-hold'
import type { AgentStatusApplier } from '../ingest/agent-status-applier'
import type { PaneKeyAliases } from '../panes/pane-key-aliases'
import { type EnrichedAgentHookEventPayload, isServerRow } from '../rows/status-row-types'

type Row = EnrichedAgentHookEventPayload

/** Holds a Claude permission alert until the user's own PermissionRequest hook had time to answer:
 *  the row waits at once, marked, and loses the mark when a request is still open after the hold. */
export class ClaudePermissionAlertHold {
  private readonly held = new Map<
    ClaudeToolCall,
    { timer: ReturnType<typeof setTimeout>; lapse: () => void }
  >()
  /** Open past their hold while another request was already the pane's wait. */
  private readonly queued = new WeakSet<ClaudeToolRequest>()

  constructor(
    private readonly state: HookListenerState,
    private readonly host: {
      aliases: Pick<PaneKeyAliases, 'resolve'>
      closedDialogSince: (paneKey: string, at: number) => boolean
      approve: (row: Row) => void
      restate: AgentStatusApplier['restate']
      waitResumed: (paneKey: string) => void
    }
  ) {}

  /** Marks a wait while every request it stands for is held; one without an identity is never held. */
  mark(row: Row, fromAgentHook: boolean): Row {
    const held = this.holdsWait(row, fromAgentHook)
    // Only this hold may mark a row, since only it can drop the mark again.
    return held === (row.payload.awaitingPermissionHook === true)
      ? row
      : { ...row, payload: { ...row.payload, awaitingPermissionHook: held || undefined } }
  }

  /** Once the pane's own request ended, the next one still open is its wait instead of work. */
  nextWait(event: AgentHookEventPayload): AgentHookEventPayload {
    const { agentType, state } = event.payload
    const open = this.openRequests(event.paneKey)
    if (event.hasExplicitPrompt || event.opensTurn) {
      // Esc can end a subagent's request without a hook, so a new turn never waits on an older one.
      open.forEach((request) => this.queued.delete(request))
      return event
    }
    if (agentType !== 'claude' || state !== 'working') {
      return event
    }
    const call = open.find(
      (request): request is ClaudeToolCall =>
        request.kind === 'tool' && request.awaitingUser === true && this.queued.has(request)
    )
    return (call && !this.turnEnded(event, call) && this.waitOn(event, call)) || event
  }

  /** The host is stopping and cannot check later, so what is still open alerts now. */
  releaseAll(): void {
    for (const { timer, lapse } of this.held.values()) {
      clearTimeout(timer)
      lapse()
    }
  }

  private holdsWait(row: Row, fromAgentHook: boolean): boolean {
    // A relayed pane's open requests live on its host.
    if (
      row.payload.agentType !== 'claude' ||
      row.payload.state !== 'waiting' ||
      row.connectionId !== null
    ) {
      return false
    }
    const awaiting = this.openRequests(row.paneKey).filter(
      (request) => request.kind !== 'tool' || request.awaitingUser
    )
    if (fromAgentHook && !row.isReplay && row.hookEventName === 'PermissionRequest') {
      this.hold(row, awaiting)
    }
    return (
      awaiting.length > 0 &&
      awaiting.every((request) => request.kind === 'tool' && this.held.has(request))
    )
  }

  private openRequests(paneKey: string): readonly ClaudeToolRequest[] {
    return this.state.claudeOpenToolUsesByPaneKey.get(paneKey) ?? []
  }

  private hold(row: Row, awaiting: readonly ClaudeToolRequest[]): void {
    const call = awaiting.find(
      (request): request is ClaudeToolCall =>
        request.kind === 'tool' &&
        request.toolUseId === row.toolUseId &&
        request.toolAgentId === row.toolAgentId &&
        !isClaudePluginToolUseId(request.toolUseId) &&
        !isAskUserQuestionTool(request.toolName)
    )
    if (!call || this.held.has(call) || this.queued.has(call)) {
      return
    }
    const lapse = (): void => this.lapse(row.paneKey, call)
    const timer = setTimeout(lapse, PROMPT_ATTENTION_HOLD_MS)
    timer.unref?.()
    this.held.set(call, { timer, lapse })
  }

  private lapse(heldPaneKey: string, call: ClaudeToolCall): void {
    this.held.delete(call)
    const paneKey = this.host.aliases.resolve(heldPaneKey)
    const row = this.state.lastStatusByPaneKey.get(paneKey)
    if (
      !call.awaitingUser ||
      !this.openRequests(paneKey).includes(call) ||
      !row ||
      !isServerRow(row)
    ) {
      return
    }
    // Only a lead call opens its dialog as it asks; a background agent's opens after its hooks gave no decision.
    if (
      call.toolAgentId === undefined &&
      call.openedAt !== undefined &&
      this.host.closedDialogSince(paneKey, call.openedAt)
    ) {
      this.host.approve(row)
      delete call.awaitingUser
      return
    }
    if (row.payload.state === 'waiting' && !row.payload.awaitingPermissionHook) {
      this.queued.add(call)
      return
    }
    // The row may show another request, or work after a parallel one settled first; this one still waits.
    const waiting = this.turnEnded(row, call) ? null : this.waitOn(row, call)
    if (waiting) {
      this.host.restate(waiting)
      if (row.payload.state !== 'waiting') {
        this.host.waitResumed(row.paneKey)
      }
    }
  }

  /** An interrupt ends the lead's turn without settling its open calls. */
  private turnEnded(row: AgentHookEventPayload, call: ClaudeToolCall): boolean {
    return call.toolAgentId === undefined && row.payload.mainAgent?.state === 'done'
  }

  private waitOn(row: AgentHookEventPayload, call: ClaudeToolCall): AgentHookEventPayload | null {
    const payload = resumeClaudePermissionWait(this.state, row.paneKey, call)
    return (
      payload && {
        ...row,
        hookEventName: 'PermissionRequest',
        hasExplicitPrompt: undefined,
        toolUseId: call.toolUseId,
        toolAgentId: call.toolAgentId,
        toolAgentType: call.toolAgentType,
        payload
      }
    )
  }
}
