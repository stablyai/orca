import { cliWriterExecutionMatcher, type CliWriterExecutionMatches } from './cli-writer-observation'
import type {
  AgentStatusClearIpcPayload,
  AgentStatusIpcPayload
} from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { ClaudeStatusLineRateLimits } from '../../../shared/agent-usage/rate-limits/claude-statusline-rate-limits'
import type { HookTransportInterferenceReport } from '../../../shared/agent-hook-listener/transport/agent-hook-transport-interference'
import type { HookListenerState } from '../../../shared/agent-hook-listener/listener-state'
import type {
  AgentHookAuthorityEvidence,
  AgentHookProviderSessionIdentity,
  AgentHookStatusChangeEntry,
  AgentHookStatusFreshnessObservation,
  EnrichedAgentHookEventPayload,
  StatusDropListener
} from './server-types'
import { toAgentStatusIpcPayload } from './server-status-identity'
import { combinedAgentStatusEntries } from './combined-agent-status-entries'
import { PaneTimers } from './program-status/pane-timers'
import { ProviderSessionStatusRows } from './provider-session-status-rows'
import { ProgramStatusFacetStore } from './program-status/facet-store'
import { AgentHookServerAgentIdentities } from './server-agent-identities'
import { publishedOrcaSessionId } from '../identity/pane-agent-identities'

export abstract class AgentHookServerListeners extends AgentHookServerAgentIdentities {
  protected statusChangeNotificationVersion = 0
  protected cliWriterExecutionMatches: CliWriterExecutionMatches | null = null

  setCliWriterExecutionMatcher(...args: Parameters<typeof cliWriterExecutionMatcher>): void {
    this.cliWriterExecutionMatches = cliWriterExecutionMatcher(...args)
  }
  protected readonly programStatusFacets = new ProgramStatusFacetStore()
  /** Retry yielded OSC 7501 reports when hook precedence expires; programs may not resend. */
  protected readonly hookSilenceRechecks = new PaneTimers()
  /** Coalesce facet-only ticks that arrive at PTY chunk rate. */
  protected readonly programStatusFacetRepublishes = new PaneTimers()
  protected readonly providerSessionStatusRows = new ProviderSessionStatusRows({
    snapshot: () => this.getStatusSnapshot(),
    snapshotForPane: (paneKey) => this.getStatusSnapshotForPane(paneKey)
  })

  setStartupPromptClaimListener(
    listener: (body: unknown) => boolean | 'pending',
    clear: () => void
  ): void {
    this.subscribers.startupPromptClaim = listener
    this.subscribers.clearStartupPromptClaims = clear
  }

  protected emitEnrichedStatus(row: EnrichedAgentHookEventPayload): void {
    this.subscribers.emitStatus(this.programStatusFacets.stitch(row))
  }

  getCanonicalStatusSnapshot() {
    return this.canonicalStatus.store.getSnapshot()
  }

  _resetCanonicalStatusForTests(): void {
    this.resetCanonicalStatus()
  }

  protected resetCanonicalStatus(): void {
    this.canonicalStatus.reset()
    this.providerSessionStatusRows.invalidate()
    this.agentIdentities.dropCanonical()
    this.providerRowsByTab = null
  }

  /** `withAgentIds` false: an internal notification that outputs no ID does no ID work. */
  private combinedStatusEntries(
    paneKey?: string,
    withAgentIds = true
  ): EnrichedAgentHookEventPayload[] {
    return combinedAgentStatusEntries(
      {
        state: this.state,
        programStatusFacets: this.programStatusFacets,
        ...(withAgentIds
          ? { canonicalIdentity: (key: string) => this.agentIdentities.canonicalIdentity(key) }
          : {}),
        canonicalStatus: this.canonicalStatus
      },
      paneKey
    )
  }
  /** Report repeated hook-body truncation once per process; fail-open handling otherwise hides it (#11217). */
  setTransportInterferenceListener(
    listener: ((report: HookTransportInterferenceReport) => void) | null
  ): void {
    this.subscribers.transportInterference = listener
  }

  setListener(listener: ((payload: EnrichedAgentHookEventPayload) => void) | null): void {
    this.subscribers.agentStatus = listener
    if (!listener) {
      return
    }
    // One failing replay subscriber must not starve other panes.
    for (const payload of this.combinedStatusEntries()) {
      try {
        listener({ ...payload, isReplay: true })
      } catch (err) {
        console.error('[agent-hooks] replay listener threw', err)
      }
    }
  }

  // Claude statusline carries usage windows for RateLimitService, not agent status.
  setClaudeStatusLineListener(
    listener: ((event: ClaudeStatusLineRateLimits) => void) | null
  ): void {
    this.subscribers.claudeStatusLine = listener
  }

  subscribeStatusChanges(listener: (statuses: AgentHookStatusChangeEntry[]) => void): () => void {
    return this.subscribers.changes.subscribe(listener)
  }

  /** Accepted duplicate evidence renews leases without becoming a semantic row mutation. */
  subscribeStatusFreshness(
    listener: (status: AgentHookStatusFreshnessObservation) => void
  ): () => void {
    return this.subscribers.freshness.subscribe(listener)
  }

  subscribeProviderSessionChanges(
    listener: (providerSessions: AgentHookProviderSessionIdentity[]) => void
  ): () => void {
    return this.subscribers.providerSessions.subscribe(listener)
  }

  /** Include user-dismissed rows, which bypass pane-clear events but must still retire pane-owned UI. */
  subscribeStatusDrop(listener: StatusDropListener): () => void {
    return this.subscribers.drops.subscribe(listener)
  }

  /** Enriched changes only; no replay. */
  subscribeEnrichedStatus(listener: (payload: EnrichedAgentHookEventPayload) => void): () => void {
    return this.subscribers.enriched.subscribe(listener)
  }

  /** Replay is durable evidence from a prior runtime, not a live observation. */
  protected withdrawReplayObservation(paneKey: string): void {
    if (this.runtimeObservedStatusPaneKeys.delete(paneKey)) {
      this.notifyStatusChangeListeners()
    }
  }

  setPaneStatusClearListener(listener: ((clear: AgentStatusClearIpcPayload) => void) | null): void {
    this.subscribers.paneStatusCleared = listener
  }

  /** Survives window teardown and works under headless serve, unlike the window's single listener slot. */
  subscribePaneStatusClear(listener: (clear: AgentStatusClearIpcPayload) => void): () => void {
    return this.subscribers.paneClears.subscribe(listener)
  }

  getStatusSnapshot(options?: { excludeEndedProviderSessions?: boolean }): AgentStatusIpcPayload[] {
    const entries = options?.excludeEndedProviderSessions
      ? this.combinedStatusEntries().filter(
          (entry) => !(entry.providerSessionOnly && entry.agentPresence?.ended)
        )
      : this.combinedStatusEntries()
    return entries.map(toAgentStatusIpcPayload)
  }

  /** Include metadata-only provider identities. */
  getProviderSessionIdentities(): AgentHookProviderSessionIdentity[] {
    return this.buildStatusChangeNotification().providerSessions
  }

  getStatusRowsForPaneOrHandle(
    paneKey: string,
    terminalHandle?: string | null
  ): AgentStatusIpcPayload[] {
    const handlePaneKey = terminalHandle
      ? this.paneKeyByTerminalHandle.get(terminalHandle)
      : undefined
    const entries =
      !handlePaneKey || handlePaneKey === paneKey
        ? this.combinedStatusEntries(paneKey)
        : [paneKey, handlePaneKey].flatMap((key) => this.combinedStatusEntries(key))
    return entries.length === 0 ? [] : entries.map(toAgentStatusIpcPayload)
  }

  getStatusSnapshotForPane(paneKey: string): AgentStatusIpcPayload[] {
    const legacy = this.state.lastStatusByPaneKey.get(paneKey)
    if (legacy) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Main admits enriched legacy rows; the shared view declares their base event type.
      const row = legacy as EnrichedAgentHookEventPayload
      return [toAgentStatusIpcPayload(this.programStatusFacets.stitch(row))]
    }
    const rows: AgentStatusIpcPayload[] = []
    for (const [subjectKey, subject] of this.canonicalStatus.subjectsByPane.get(paneKey) ?? []) {
      const status = this.canonicalStatus.store.getParent(subject)?.status
      const identity = status?.structuredHost
        ? undefined
        : this.agentIdentities.canonicalIdentity(subjectKey)
      if (status) {
        const orcaSessionId = publishedOrcaSessionId(identity)
        rows.push(orcaSessionId !== undefined ? { ...status, orcaSessionId } : status)
      }
    }
    return rows
  }

  /** The lead's full final reply for the finished turn `leadTurnKey` names, when this runtime admitted one. */
  getAcceptedReply(paneKey: string, leadTurnKey: number): string | undefined {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Main admits enriched legacy rows; the shared view declares their base event type.
    const row = this.state.lastStatusByPaneKey.get(paneKey) as
      | EnrichedAgentHookEventPayload
      | undefined
    return row?.acceptedReply?.leadTurnKey === leadTurnKey ? row.acceptedReply.text : undefined
  }

  getHydratedAuthorityCommitments(): readonly AgentHookAuthorityEvidence[] {
    return this.launchAuthority.restored
  }

  getCurrentAuthorityObservations(): readonly AgentHookAuthorityEvidence[] {
    return this.launchAuthority.observations()
  }

  protected buildStatusChangeNotification(): {
    statuses: AgentHookStatusChangeEntry[]
    providerSessions: AgentHookProviderSessionIdentity[]
  } {
    const statuses: AgentHookStatusChangeEntry[] = []
    const providerSessions: AgentHookProviderSessionIdentity[] = []
    for (const enriched of this.combinedStatusEntries(undefined, false)) {
      const paneKey = enriched.paneKey
      if (enriched.providerSession) {
        providerSessions.push({
          paneKey,
          sessionId: enriched.providerSession.id,
          ...(enriched.providerSession.transcriptPath
            ? { transcriptPath: enriched.providerSession.transcriptPath }
            : {}),
          ...(enriched.worktreeId ? { worktreeId: enriched.worktreeId } : {})
        })
      }
      if (!enriched.providerSessionOnly) {
        statuses.push({
          paneKey,
          state: enriched.payload.state,
          receivedAt: enriched.receivedAt,
          observedInCurrentRuntime:
            Boolean(enriched.structuredHost) || this.runtimeObservedStatusPaneKeys.has(paneKey)
        })
      }
    }
    return { statuses, providerSessions }
  }

  protected notifyStatusChangeListeners(): void {
    this.providerRowsByTab = null
    this.statusChangeNotificationVersion++
    if (this.subscribers.changes.size === 0 && this.subscribers.providerSessions.size === 0) {
      return
    }
    const { statuses, providerSessions } = this.buildStatusChangeNotification()
    this.subscribers.changes.emit(statuses)
    this.subscribers.providerSessions.emit(providerSessions)
  }

  getStatusChangeSnapshot(): AgentHookStatusChangeEntry[] {
    return this.buildStatusChangeNotification().statuses
  }

  _getStateForTests(): HookListenerState {
    return this.state
  }
}
