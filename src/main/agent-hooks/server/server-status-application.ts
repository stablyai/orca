import { deriveCliWriterTopology } from './cli-writer-observation'
import { AGENT_STATUS_2A_CURRENT_PRODUCER_MODE } from '../../../shared/agent-status/transport/agent-status-legacy-adapter'
import { admitLegacyAgentStatus } from '../../../shared/agent-hook-listener/listener-state'
import type { EnrichedAgentHookEventPayload } from './server-types'
import { PromptSentTelemetry } from './prompt-sent-telemetry'
import { AgentHookServerStatusInference } from './server-status-inference'

export abstract class AgentHookServerStatusApplication extends AgentHookServerStatusInference {
  protected readonly promptSentTelemetry = new PromptSentTelemetry()

  protected refreshTerminalStatusEvidence(
    previous: EnrichedAgentHookEventPayload,
    mutationBefore?: EnrichedAgentHookEventPayload,
    /** restatesHookRow: a program lease renews and republishes only a hook row's evidence clock; receivedAt stays the last hook's time for precedence. */
    options: { emitEnrichedStatus?: boolean; newRun?: boolean; restatesHookRow?: boolean } = {}
  ): void {
    const { emitEnrichedStatus = false, newRun = false, restatesHookRow = false } = options
    if (!this.canWriteLegacyStatusRow(previous)) {
      return
    }
    const connectionClearWatermark = previous.connectionId
      ? this.connectionTimestampWatermarkById.get(previous.connectionId)
      : undefined
    const now = Math.max(Date.now(), (connectionClearWatermark ?? -1) + 1)
    if (previous.connectionId) {
      this.connectionTimestampWatermarkById.set(previous.connectionId, now)
    }
    const {
      receivedAt: _receivedAt,
      evidenceObservedAt: _evidenceObservedAt,
      stateStartedAt,
      observation: _observation,
      restoredUnconfirmed: _restoredUnconfirmed,
      isReplay: _isReplay,
      ...payload
    } = previous
    const refreshed = deriveCliWriterTopology(
      {
        ...payload,
        receivedAt: restatesHookRow ? previous.receivedAt : now,
        evidenceObservedAt: now,
        stateStartedAt,
        observation: restatesHookRow
          ? this.rowTiming.stamp({ ...payload, isReplay: true }, 'hook', now)
          : this.rowTiming.stamp(
              payload,
              previous.observation?.origin === 'launch' && !newRun ? 'launch' : 'osc',
              now
            )
      },
      mutationBefore ?? previous,
      this.cliWriterExecutionMatches,
      newRun
    )
    const firstRuntimeObservation = !this.runtimeObservedStatusPaneKeys.has(refreshed.paneKey)
    this.runtimeObservedStatusPaneKeys.add(refreshed.paneKey)
    if (!this.writeLegacyStatusRow(refreshed)) {
      return
    }
    this.commitStatusRowMutation(mutationBefore ?? previous, refreshed)
    this.statusPersistence.schedule()
    // Hidden resume identity can still say working; it must not renew awake or mobile leases.
    if (refreshed.providerSessionOnly === true) {
      return
    }
    if (firstRuntimeObservation) {
      this.notifyStatusChangeListeners()
    }
    this.subscribers.freshness.emit({
      paneKey: refreshed.paneKey,
      state: refreshed.payload.state,
      receivedAt: now,
      observedInCurrentRuntime: true,
      ...(refreshed.worktreeId ? { worktreeId: refreshed.worktreeId } : {}),
      ...(refreshed.terminalHandle ? { terminalHandle: refreshed.terminalHandle } : {})
    })
    if (emitEnrichedStatus || restatesHookRow) {
      this.emitEnrichedStatus(refreshed)
    }
  }

  protected writeLegacyStatusRow(entry: EnrichedAgentHookEventPayload): boolean {
    return admitLegacyAgentStatus(
      this.state,
      'main-status-update',
      entry,
      AGENT_STATUS_2A_CURRENT_PRODUCER_MODE
    )
  }
}
