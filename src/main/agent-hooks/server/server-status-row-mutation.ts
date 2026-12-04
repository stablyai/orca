import type { AgentStatusObservationOrigin } from '../../../shared/agent-status/contracts/agent-status-observation'
import { resumedAcceptedTurn } from './pane-agent-turn-continuity'
import type { AgentHookEventPayload } from '../../../shared/agent-hook-listener/listener-event'
import { RelaySessionGenerations } from './server-relay-sessions'

import type { EnrichedAgentHookEventPayload } from './server-types'

import { ClaudeOwedNotificationExpiryTimers } from '../../../shared/agent-hook-listener/providers/claude/background-tasks/claude-owed-notification-expiry-timers'

import { AgentHookServerStatusApplication } from './server-status-application'

export abstract class AgentHookServerStatusRowMutation extends AgentHookServerStatusApplication {
  protected preserveAcceptedTurn(
    previous: EnrichedAgentHookEventPayload | undefined,
    incoming: AgentHookEventPayload,
    before: EnrichedAgentHookEventPayload | undefined,
    origin: AgentStatusObservationOrigin
  ): EnrichedAgentHookEventPayload | null | undefined {
    const resumed = previous && resumedAcceptedTurn(previous, incoming, origin)
    if (!resumed) {
      return null
    }
    if (!this.writeLegacyStatusRow(resumed)) {
      return undefined
    }
    this.runtimeObservedStatusPaneKeys.add(resumed.paneKey)
    this.commitStatusRowMutation(before, resumed)
    this.scheduleStatusPersist()
    return resumed
  }

  /** Store an accepted row and tell every reader; the restart id and stamp-only mark ride only this delivery. */
  protected storeAndPublishStatus(
    rowBefore: EnrichedAgentHookEventPayload | undefined,
    enriched: EnrichedAgentHookEventPayload,
    fromAgentHook: boolean,
    authorityRestartId: string | undefined,
    turnCompletionOnly: true | undefined
  ): boolean {
    if (!this.writeLegacyStatusRow(enriched)) {
      return false
    }
    this.commitAppliedStatusRow(rowBefore, enriched, fromAgentHook, turnCompletionOnly)
    // Structured rows serialize nothing; skip the persistence walk for streaming chat updates.
    if (!enriched.structuredHost) {
      this.scheduleStatusPersist()
    }
    this.notifyStatusChangeListeners()
    this.emitEnrichedStatus(
      authorityRestartId || turnCompletionOnly
        ? {
            ...enriched,
            ...(authorityRestartId ? { authorityRestartId } : {}),
            ...(turnCompletionOnly ? { turnCompletionOnly } : {})
          }
        : enriched
    )
    return true
  }

  protected readonly claudeOwedNotificationExpiry = new ClaudeOwedNotificationExpiryTimers(
    this.state
  )

  protected readonly relaySessions = new RelaySessionGenerations()

  protected override clearAllTranscriptPolls(): void {
    this.claudeOwedNotificationExpiry.clearAll()
    super.clearAllTranscriptPolls()
  }

  protected override clearTranscriptPoll(paneKey: string): void {
    this.claudeOwedNotificationExpiry.cancel(paneKey)
    super.clearTranscriptPoll(paneKey)
  }

  // Every row mutation passes here, including cancellation and pane moves.
  protected override commitStatusRowMutation(
    before: EnrichedAgentHookEventPayload | null | undefined,
    after: EnrichedAgentHookEventPayload | null | undefined,
    emit = true,
    turnCompletionOnly?: true
  ): boolean {
    if (before && (!after || before.paneKey !== after.paneKey)) {
      this.claudeOwedNotificationExpiry.cancel(before.paneKey)
    }
    if (after) {
      this.claudeOwedNotificationExpiry.arm(after.paneKey, (row) => {
        if (this.server) {
          this.applyRestatedStatus(row)
        }
      })
    }
    return super.commitStatusRowMutation(before, after, emit, turnCompletionOnly)
  }
}
