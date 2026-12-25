import type { ParsedAgentStatusPayload } from '../../../shared/agent-status/contracts/agent-status-types'
import type { AgentStatusObservationOrigin } from '../../../shared/agent-status/contracts/agent-status-observation'
import { HookRowWorkspaceFiling, type HookRowWorkspace } from './hook-row-workspace-filing'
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
import { noteTerminalTurnDuringWait, withoutEndedWait } from './ended-passive-wait'
import { programBlockKeptByHook } from './program-status/hook-precedence'
import { AgentHookServerStatusApplication } from './server-status-application'

export abstract class AgentHookServerStatusRowMutation extends AgentHookServerStatusApplication {
  protected readonly rowFiling = new HookRowWorkspaceFiling()

  /** Files each row under its terminal's workspace (a teammate's own, in a shared agent's Home); a
   *  null answer drops the row. Without one, rows keep the workspace they report. */
  setHookRowWorkspace(resolve: HookRowWorkspace | null): void {
    this.rowFiling.setResolver(resolve)
  }

  /** Every row write passes here, so a wait that a terminal-reported turn ended is dropped here too. */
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
    return {
      authorityRestartId,
      codexRosterAuthority,
      liftRestartTokenFence,
      payload: withoutEndedWait(this.state, payload)
    }
  }

  protected writeAdmittedLegacyStatusRow(
    entry: EnrichedAgentHookEventPayload,
    onCommitted?: () => void
  ): boolean {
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

  /** The hook row keeps the pane, but its wait is over; the new turn's prompt hook may land later or never. */
  protected endWaitAtProgramTurn(
    previous: EnrichedAgentHookEventPayload,
    payload: ParsedAgentStatusPayload,
    workingSince: number | undefined
  ): void {
    if (
      noteTerminalTurnDuringWait(this.state, previous, payload, workingSince) &&
      previous.payload.passiveWaitReason !== undefined
    ) {
      const { passiveWaitReason: _ended, ...held } = previous.payload
      this.refreshTerminalStatusEvidence({ ...previous, payload: held }, previous, {
        restatesHookRow: true
      })
    }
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

  protected readonly dshChildLivenessExpiry = new DshChildLivenessExpiryTimers(this.state)

  protected readonly relaySessions = new RelaySessionGenerations()

  private readonly publishRestatedRow = (row: AgentHookEventPayload): void => {
    if (this.server) {
      this.applyRestatedStatus(row)
    }
  }

  private rearmIgnoredDshHook(source: string, body: unknown): null {
    if (source === 'dsh') {
      const paneKey = dshHookPaneKey(this.state, body, this.env)
      if (paneKey) {
        this.dshChildLivenessExpiry.arm(paneKey, this.publishRestatedRow)
      }
    }
    return null
  }

  protected fileLocalHookRow(
    row: AgentHookEventPayload | null,
    source: string,
    body: unknown
  ): AgentHookEventPayload | null {
    return row ? this.rowFiling.file(row) : this.rearmIgnoredDshHook(source, body)
  }

  // Every row mutation passes here, including cancellation and pane moves.
  protected override commitStatusRowMutation(
    before: EnrichedAgentHookEventPayload | null | undefined,
    after: EnrichedAgentHookEventPayload | null | undefined,
    emit = true
  ): boolean {
    if (before && (!after || before.paneKey !== after.paneKey)) {
      this.dshChildLivenessExpiry.clear(before.paneKey)
    }
    if (after) {
      this.claudeOwedNotificationExpiry.arm(after.paneKey, this.publishRestatedRow)
      this.dshChildLivenessExpiry.arm(after.paneKey, this.publishRestatedRow)
    }
    return super.commitStatusRowMutation(before, after, emit)
  }
}
