import type { ClaudeToolCall } from '../../../shared/agent-hook-listener/claude-tool-request-identity'
import type { HookListenerState } from '../../../shared/agent-hook-listener/listener-state'
import { isAskUserQuestionTool } from '../../../shared/agent-status/lifecycle/agent-question-answered-intent'
import type { EnrichedAgentHookEventPayload } from './server-types'

const PERMISSION_ATTENTION_GRACE_MS = 1_000

type PermissionWaits = {
  worktreeId: string | undefined
  launchToken: string | undefined
  sessionId: string | undefined
  requests: Map<ClaudeToolCall, ReturnType<typeof setTimeout> | undefined>
  announced: boolean
}

export class ClaudePermissionAttention {
  private readonly panes = new Map<string, PermissionWaits>()

  constructor(private readonly state: HookListenerState) {}

  defer(
    row: EnrichedAgentHookEventPayload,
    announce: (row: EnrichedAgentHookEventPayload, call: ClaudeToolCall) => boolean
  ): boolean {
    const waits = this.reconcile(row.paneKey, row)
    if (
      row.connectionId !== null ||
      row.payload.agentType !== 'claude' ||
      row.payload.state !== 'waiting'
    ) {
      return false
    }
    if (row.hookEventName === 'Elicitation' || isAskUserQuestionTool(row.payload.toolName)) {
      if (waits) {
        waits.announced = true
      }
      return false
    }
    if (row.hookEventName !== 'PermissionRequest') {
      return waits !== undefined
    }

    const call = this.state.claudeOpenToolUsesByPaneKey
      .get(row.paneKey)
      ?.find(
        (entry): entry is ClaudeToolCall =>
          entry.kind === 'tool' &&
          entry.awaitingUser === true &&
          entry.toolUseId === row.toolUseId &&
          entry.toolAgentId === row.toolAgentId
      )
    if (!call) {
      // Missing or ambiguous hook identity leaves the existing immediate attention path available.
      if (waits) {
        waits.announced = true
      }
      return false
    }
    const group: PermissionWaits = waits ?? {
      worktreeId: row.worktreeId,
      launchToken: row.launchToken,
      sessionId: row.providerSession?.id,
      requests: new Map(),
      announced: false
    }
    this.panes.set(row.paneKey, group)
    if (!group.requests.has(call)) {
      const timer = group.announced
        ? undefined
        : setTimeout(
            () => this.onExpiry(row.paneKey, call, announce),
            PERMISSION_ATTENTION_GRACE_MS
          )
      timer?.unref()
      group.requests.set(call, timer)
    }
    return true
  }

  reconcile(
    paneKey: string,
    row: EnrichedAgentHookEventPayload | null | undefined
  ): PermissionWaits | undefined {
    const group = this.panes.get(paneKey)
    if (!group) {
      return undefined
    }
    if (
      !row ||
      row.connectionId !== null ||
      row.payload.agentType !== 'claude' ||
      row.paneSleep ||
      row.agentPresence?.ended ||
      row.providerSessionOnly ||
      row.restoredUnconfirmed ||
      row.worktreeId !== group.worktreeId ||
      row.launchToken !== group.launchToken ||
      row.providerSession?.id !== group.sessionId
    ) {
      this.clear(paneKey)
      return undefined
    }
    const open = this.state.claudeOpenToolUsesByPaneKey.get(paneKey)
    for (const [call, timer] of group.requests) {
      if (!call.awaitingUser || !open?.includes(call)) {
        clearTimeout(timer)
        group.requests.delete(call)
      }
    }
    if (group.requests.size === 0) {
      this.panes.delete(paneKey)
      return undefined
    }
    return group
  }

  clearAll(): void {
    for (const paneKey of this.panes.keys()) {
      this.clear(paneKey)
    }
  }

  private clear(paneKey: string): void {
    for (const timer of this.panes.get(paneKey)?.requests.values() ?? []) {
      clearTimeout(timer)
    }
    this.panes.delete(paneKey)
  }

  private onExpiry(
    paneKey: string,
    call: ClaudeToolCall,
    announce: (row: EnrichedAgentHookEventPayload, call: ClaudeToolCall) => boolean
  ): void {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The host status map stores enriched rows.
    const row = this.state.lastStatusByPaneKey.get(paneKey) as
      | EnrichedAgentHookEventPayload
      | undefined
    const group = this.reconcile(paneKey, row)
    if (!row || !group?.requests.has(call) || group.announced) {
      return
    }
    // One alert covers overlapping dialogs in the same pane.
    group.announced = announce(row, call)
  }
}
