import type {
  ClaudeToolCall,
  ClaudeToolRequest
} from '#shared/agent-hook-listener/claude-tool-request-identity'
import type { HookListenerState } from '#shared/agent-hook-listener/listener-state'
import { resumeClaudePermissionWait } from '#shared/agent-hook-listener/providers/claude/lifecycle/claude-tool-request-wait'
import { isAskUserQuestionTool } from '#shared/agent-status/lifecycle/agent-question-answered-intent'
import { PROMPT_ATTENTION_HOLD_MS } from '#shared/agent-status/lifecycle/prompt-attention-hold'
import type { AgentStatusApplier } from '../ingest/agent-status-applier'
import type { PaneKeyAliases } from '../panes/pane-key-aliases'
import type { ProgramStatusFacetStore } from '../program-status/facet-store'
import { type EnrichedAgentHookEventPayload, isServerRow } from '../rows/status-row-types'

type Row = EnrichedAgentHookEventPayload

/** Holds a Claude permission alert until the user's own PermissionRequest hook had time to answer:
 *  the row waits at once, marked, and loses the mark when a request is still open after the hold. */
export class ClaudePermissionAlertHold {
  private readonly held = new Map<
    ClaudeToolCall,
    { timer: ReturnType<typeof setTimeout>; lapse: () => void }
  >()

  constructor(
    private readonly state: HookListenerState,
    private readonly host: {
      aliases: Pick<PaneKeyAliases, 'resolve'>
      facets: Pick<ProgramStatusFacetStore, 'get'>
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
        !isAskUserQuestionTool(request.toolName)
    )
    if (!call || this.held.has(call)) {
      return
    }
    const lapse = (): void => this.lapse(row.paneKey, call, row.receivedAt)
    const timer = setTimeout(lapse, PROMPT_ATTENTION_HOLD_MS)
    timer.unref?.()
    this.held.set(call, { timer, lapse })
  }

  private lapse(heldPaneKey: string, call: ClaudeToolCall, askedAt: number): void {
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
    if (row.payload.awaitingPermissionHook) {
      this.host.restate({ ...row, payload: { ...row.payload, awaitingPermissionHook: undefined } })
    } else if (row.payload.state !== 'waiting' && !this.movedOn(row, call, askedAt)) {
      this.restoreWait(row, call)
    }
  }

  /** The turn ended, or Claude reported work after it asked, so no dialog of this call is on screen. */
  private movedOn(row: Row, call: ClaudeToolCall, askedAt: number): boolean {
    const report = this.host.facets.get(row.paneKey)
    return (
      (call.toolAgentId === undefined &&
        row.payload.mainAgent?.state === 'done' &&
        row.payload.mainAgent.stateStartedAt > askedAt) ||
      (report?.state === 'working' && report.observedAt >= askedAt)
    )
  }

  /** A parallel request that settled first took the row back to work; this one still waits. */
  private restoreWait(row: Row, call: ClaudeToolCall): void {
    const payload = resumeClaudePermissionWait(this.state, row.paneKey, call)
    if (payload) {
      this.host.restate({
        ...row,
        hookEventName: 'PermissionRequest',
        hasExplicitPrompt: undefined,
        toolUseId: call.toolUseId,
        toolAgentId: call.toolAgentId,
        toolAgentType: call.toolAgentType,
        payload
      })
      this.host.waitResumed(row.paneKey)
    }
  }
}
