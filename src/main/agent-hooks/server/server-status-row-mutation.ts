import type { ClaudeToolCall } from '../../../shared/agent-hook-listener/claude-tool-request-identity'
import type { AgentStatusObservationOrigin } from '../../../shared/agent-status/contracts/agent-status-observation'
import { resumedAcceptedTurn } from './pane-agent-turn-continuity'
import type { AgentHookEventPayload } from '../../../shared/agent-hook-listener/listener-event'
import { RelaySessionGenerations } from './server-relay-sessions'

import type { EnrichedAgentHookEventPayload, IncomingAgentHookEvent } from './server-types'

import { ClaudeOwedNotificationExpiryTimers } from '../../../shared/agent-hook-listener/providers/claude/background-tasks/claude-owed-notification-expiry-timers'
import { DshChildLivenessExpiryTimers } from '../../../shared/agent-hook-listener/providers/dsh/dsh-child-liveness-expiry-timers'
import { dshHookPaneKey } from '../../../shared/agent-hook-listener/providers/dsh/dsh-child-liveness'

import {
  shouldKeepClaudePermissionVisible,
  withHeldChildWaitMainAgent
} from './server-claude-status-rules'
import { programBlockKeptByHook } from './program-status/hook-precedence'
import { ClaudePermissionAttention } from './claude-permission-attention'
import { AgentHookServerStatusApplication } from './server-status-application'

export abstract class AgentHookServerStatusRowMutation extends AgentHookServerStatusApplication {
  protected stripIngestOnlyFields(event: IncomingAgentHookEvent) {
    const {
      authorityRestartId,
      codexRosterAuthority,
      rooted: _rooted,
      liftRestartTokenFence,
      endedByUser: _endedByUser,
      spooledAgeMs: _spooledAgeMs,
      ...payload
    } = event
    return { authorityRestartId, codexRosterAuthority, liftRestartTokenFence, payload }
  }

  protected writeAdmittedLegacyStatusRow(
    entry: EnrichedAgentHookEventPayload,
    onCommitted?: () => void,
    fromLiveHook = false
  ): boolean {
    if (
      fromLiveHook &&
      !entry.isReplay &&
      this.claudePermissionAttention.defer(entry, this.publishClaudePermissionAttention)
    ) {
      entry.payload = { ...entry.payload, claudePermissionWait: true }
    }
    if (!this.writeLegacyStatusRow(entry)) {
      return false
    }
    onCommitted?.()
    return true
  }

  protected holdClaudePermissionRow(
    previous: EnrichedAgentHookEventPayload,
    incoming: AgentHookEventPayload,
    rowBefore: EnrichedAgentHookEventPayload | undefined,
    onAccepted?: () => void,
    onCommitted?: () => void
  ): EnrichedAgentHookEventPayload | null | undefined {
    if (!shouldKeepClaudePermissionVisible(previous, incoming)) {
      return null
    }
    const held = withHeldChildWaitMainAgent(previous, incoming)
    // Child prompts preserve main-agent progress and its paired shell evidence; the main agent's own waits do not.
    if (previous.toolAgentId) {
      onAccepted?.()
    }
    if (held !== previous) {
      if (
        !this.writeAdmittedLegacyStatusRow(held, previous.toolAgentId ? onCommitted : undefined)
      ) {
        return undefined
      }
      this.scheduleStatusPersist()
    } else if (previous.toolAgentId) {
      onCommitted?.()
    }
    this.commitStatusRowMutation(rowBefore, held)
    // Pushed readers need main-agent changes already visible in snapshots.
    if (held.payload !== previous.payload) {
      this.emitEnrichedStatus(held)
    }
    return held
  }

  /** A kept block stays the program's, so its next report settles it; an unnamed event opens no turn. */
  protected keepProgramBlock(
    previous: EnrichedAgentHookEventPayload | undefined,
    event: AgentHookEventPayload,
    origin: AgentStatusObservationOrigin
  ): { effectivePayload: AgentHookEventPayload; rowOrigin: AgentStatusObservationOrigin } {
    const payload =
      origin === 'hook' && previous && this.sameTerminalOwner(previous, event)
        ? programBlockKeptByHook(
            previous,
            event.payload,
            this.programStatusFacets.get(event.paneKey)
          )
        : undefined
    return payload
      ? { effectivePayload: { ...event, hookEventName: undefined, payload }, rowOrigin: 'osc' }
      : { effectivePayload: event, rowOrigin: origin }
  }

  protected preserveAcceptedTurn(
    previous: EnrichedAgentHookEventPayload | undefined,
    incoming: AgentHookEventPayload,
    before: EnrichedAgentHookEventPayload | undefined,
    origin: AgentStatusObservationOrigin,
    onCommitted?: () => void
  ): EnrichedAgentHookEventPayload | null | undefined {
    const resumed = previous && resumedAcceptedTurn(previous, incoming, origin)
    if (!resumed) {
      return null
    }
    if (!this.writeAdmittedLegacyStatusRow(resumed, onCommitted)) {
      return undefined
    }
    this.runtimeObservedStatusPaneKeys.add(resumed.paneKey)
    this.commitStatusRowMutation(before, resumed)
    this.scheduleStatusPersist()
    return resumed
  }

  protected readonly claudeOwedNotificationExpiry = new ClaudeOwedNotificationExpiryTimers(
    this.state
  )

  protected readonly claudePermissionAttention = new ClaudePermissionAttention(this.state)

  protected readonly dshChildLivenessExpiry = new DshChildLivenessExpiryTimers(this.state)

  protected readonly relaySessions = new RelaySessionGenerations()

  private readonly publishRestatedRow = (row: AgentHookEventPayload): void => {
    if (this.server) {
      this.applyRestatedStatus(row)
    }
  }

  protected rearmIgnoredDshHook(source: string, body: unknown): null {
    if (source === 'dsh') {
      const paneKey = dshHookPaneKey(this.state, body, this.env)
      if (paneKey) {
        this.dshChildLivenessExpiry.arm(paneKey, this.publishRestatedRow)
      }
    }
    return null
  }

  // Every row mutation passes here, including cancellation and pane moves.
  protected override commitStatusRowMutation(
    before: EnrichedAgentHookEventPayload | null | undefined,
    after: EnrichedAgentHookEventPayload | null | undefined,
    emit = true
  ): boolean {
    if (before && (!after || before.paneKey !== after.paneKey)) {
      this.claudePermissionAttention.reconcile(before.paneKey, undefined)
      this.dshChildLivenessExpiry.clear(before.paneKey)
    }
    if (after) {
      this.claudePermissionAttention.reconcile(after.paneKey, after)
      this.claudeOwedNotificationExpiry.arm(after.paneKey, this.publishRestatedRow)
      this.dshChildLivenessExpiry.arm(after.paneKey, this.publishRestatedRow)
    }
    return super.commitStatusRowMutation(before, after, emit)
  }

  private readonly publishClaudePermissionAttention = (
    row: EnrichedAgentHookEventPayload,
    call: ClaudeToolCall
  ): boolean => {
    const published = this.applyRestatedStatus({
      ...row,
      hookEventName: 'PermissionRequest',
      hasExplicitPrompt: undefined,
      isReplay: undefined,
      toolUseId: call.toolUseId,
      toolAgentId: call.toolAgentId,
      toolAgentType: call.toolAgentType,
      payload: {
        ...row.payload,
        state: 'waiting',
        workingMode: undefined,
        interactivePrompt: undefined,
        turnCompletedAt: undefined,
        claudePermissionWait: undefined,
        toolName: call.toolName,
        toolInput: call.toolInput
      }
    })
    return published !== undefined && published !== row
  }
}
