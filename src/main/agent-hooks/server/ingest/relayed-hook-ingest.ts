import {
  MAX_PANE_KEY_LEN,
  warnOnHookEnvOrVersionMismatch
} from '#shared/agent-hook-listener/listener-limits'
import { reportsOnlyClaudeModel } from '#shared/agent-hook-listener/providers/claude/lifecycle/claude-model-switch'
import type { AgentHookAttributionDiagnostics } from '#shared/agent-hook-listener/state/agent-hook-attribution-diagnostics'
import { normalizeHostTurnRevision } from '#shared/agent-hook-listener/transport/agent-hook-interrupt-reconciliation'
import { restoreShedStatusFields } from '#shared/agent-hook-listener/transport/agent-hook-shed-fields'
import { launchTokenHash } from '#shared/agent-hook-listener/transport/agent-hook-spool'
import { agentProviderSessionsEqual } from '#shared/agent-session/lifecycle/resume/agent-provider-session-equality'
import { promptsOnMode } from '#shared/agent-session/lifecycle/resume/provider-session-live-settings'
import type { AgentStatusObservationSequencer } from '#shared/agent-status/contracts/agent-status-observation'
import {
  AGENT_STATUS_LEGACY_UNADVERTISED_PEER_CAPABILITIES,
  canAdmitLegacyAgentStatus,
  olderPeerAgentStatusLegacyMode
} from '#shared/agent-status/transport/agent-status-legacy-adapter'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { LaunchAuthority } from '../panes/launch-authority'
import type { PaneKeyAliases } from '../panes/pane-key-aliases'
import type { PaneStatusGate } from '../panes/pane-status-gate'
import type { PaneStatusTeardown } from '../panes/pane-status-teardown'
import type { RetainedLaunches } from '../panes/retained-launches'
import type { TerminalPaneHost } from '../panes/terminal-pane-host'
import type { HookRowWorkspaceFiling } from '../rows/hook-row-workspace-filing'
import type { HookStatusRows } from '../rows/hook-status-rows'
import type { RuntimeObservedPanes } from '../rows/runtime-observed-panes'
import type { HookServerRun } from '../transport/hook-server-run'
import type { RelaySessionGenerations } from '../transport/relay-session-generations'
import type { TerminalModelWaits } from '../turns/terminal-model-waits'
import type { AgentStatusApplier } from './agent-status-applier'
import { trackEmptyPaneKeyHook } from './empty-pane-key-telemetry'
import type { IncomingAgentHookEvent } from './incoming-hook-event'
import { settleRelayedClaudeCompact } from './relayed-claude-compact'
import {
  isValidPiProviderSessionOnly,
  normalizeRemoteEnvelopeFields,
  observeLiveWslHook,
  type RemoteAgentStatusEnvelope,
  type RemoteEnvelopeFields,
  resolveRemoteEvidenceObservedAt,
  resolveStatedPayload
} from './remote-envelope-normalization'

function isAdmittedEnvelope(envelope: RemoteAgentStatusEnvelope, connectionId: unknown): boolean {
  if (
    !canAdmitLegacyAgentStatus(
      'main-status-update',
      olderPeerAgentStatusLegacyMode(
        envelope?.advertisedAgentStatusCapabilities ??
          AGENT_STATUS_LEGACY_UNADVERTISED_PEER_CAPABILITIES
      )
    )
  ) {
    return false
  }
  return (
    (connectionId === null || typeof connectionId === 'string') &&
    Boolean(envelope) &&
    typeof envelope.paneKey === 'string'
  )
}

const isOptional = (value: unknown, type: 'string' | 'boolean'): boolean =>
  value === undefined || typeof value === type

/** An OMP hook whose stated source and agent disagree. */
function contradictsOmpSource(
  envelope: RemoteAgentStatusEnvelope,
  source: RemoteEnvelopeFields['source'],
  agentType: string | undefined
): boolean {
  return (
    envelope.source !== undefined &&
    (source === 'omp' || agentType === 'omp') &&
    envelope.source !== agentType
  )
}

/** Takes hooks relayed from another host. Relay payloads cross the SSH trust boundary and are validated here. */
export class RelayedHookIngest {
  constructor(
    private readonly parts: {
      rows: HookStatusRows
      run: Pick<HookServerRun, 'env'>
      aliases: Pick<PaneKeyAliases, 'resolve'>
      rowFiling: Pick<HookRowWorkspaceFiling, 'workspaceFor'>
      launchAuthority: Pick<LaunchAuthority, 'tokenHashes' | 'observe'>
      retainedLaunches: Pick<RetainedLaunches, 'hashFor'>
      paneGate: Pick<PaneStatusGate, 'decide' | 'decideHook' | 'restartRetired'>
      relaySessions: Pick<RelaySessionGenerations, 'rootProof' | 'codexRosterAuthority'>
      observations: Pick<AgentStatusObservationSequencer, 'rebind'>
      observedPanes: Pick<RuntimeObservedPanes, 'has'>
      teardown: Pick<PaneStatusTeardown, 'clear'>
      terminals: Pick<TerminalPaneHost, 'lifecycle'>
      modelWaits: Pick<TerminalModelWaits, 'observeRemoteHook'>
      attributionDiagnostics: AgentHookAttributionDiagnostics
      applier: Pick<AgentStatusApplier, 'apply'>
    }
  ) {}

  /** A restarted relay forgot the permission mode this host still holds for the conversation. */
  private withKnownPermissionMode(
    paneKey: string,
    { source, providerSession }: Pick<RemoteEnvelopeFields, 'source' | 'providerSession'>
  ): RemoteEnvelopeFields['providerSession'] {
    if (source !== 'claude' || !providerSession || providerSession.permissionMode) {
      return providerSession
    }
    const shown = this.parts.rows.get(paneKey)?.providerSession
    const known = agentProviderSessionsEqual(source, shown, providerSession)
      ? shown
      : this.parts.terminals.lifecycle?.readSavedRecord?.(paneKey)?.providerSession
    const permissionMode = agentProviderSessionsEqual(source, known, providerSession)
      ? promptsOnMode(known?.permissionMode)
      : undefined
    return permissionMode ? { ...providerSession, permissionMode } : providerSession
  }

  /** A replay from before the launch that this pane was last seen with. */
  private isStaleReplay(paneKey: string, envelope: RemoteAgentStatusEnvelope): boolean {
    if (envelope.isReplay !== true) {
      return false
    }
    const expectedLaunchTokenHash = this.parts.launchAuthority.tokenHashes.get(paneKey)
    const actualLaunchTokenHash = launchTokenHash(envelope.launchToken)
    return Boolean(expectedLaunchTokenHash) && actualLaunchTokenHash !== expectedLaunchTokenHash
  }

  /** Only the OpenCode session that the row shows may take its status away. */
  private clearUnavailableStatus(
    paneKey: string,
    envelope: RemoteAgentStatusEnvelope,
    source: RemoteEnvelopeFields['source'],
    worktreeId: string | undefined,
    connectionId: string | null
  ): void {
    const previous = this.parts.rows.get(paneKey)
    if (
      (source === 'opencode' || source === 'opencode2') &&
      previous?.connectionId === connectionId &&
      connectionId !== null &&
      previous.worktreeId === worktreeId &&
      previous.source === source &&
      previous.launchToken === envelope.launchToken &&
      this.parts.paneGate.decide(paneKey) !== 'suppress'
    ) {
      this.parts.teardown.clear(paneKey, { statusUnavailable: true })
    }
  }

  /** Relay payloads cross the SSH trust boundary and require canonical validation here. */
  ingest(envelope: RemoteAgentStatusEnvelope, connectionId: string | null): void {
    if (!isAdmittedEnvelope(envelope, connectionId)) {
      return
    }
    const trimmedConnectionId = connectionId?.trim() ?? null
    if (trimmedConnectionId === '') {
      return
    }
    // Match HTTP key normalization so local and remote events share one pane.
    const physicalPaneKey = envelope.paneKey.trim()
    let paneKey = this.parts.aliases.resolve(physicalPaneKey)
    const parsedPaneKey = parsePaneKey(paneKey)
    if (paneKey.length === 0) {
      trackEmptyPaneKeyHook(envelope, this.parts.attributionDiagnostics)
      return
    }
    if (paneKey.length > MAX_PANE_KEY_LEN || !parsedPaneKey) {
      return
    }
    if (!isOptional(envelope.isReplay, 'boolean') || !isOptional(envelope.launchToken, 'string')) {
      return
    }
    if (this.isStaleReplay(paneKey, envelope)) {
      return
    }
    if (!isOptional(envelope.tabId, 'string') || !isOptional(envelope.worktreeId, 'string')) {
      return
    }
    const reportedTabId = envelope.tabId?.trim() || undefined
    if (
      paneKey === physicalPaneKey &&
      reportedTabId !== undefined &&
      reportedTabId !== parsedPaneKey.tabId
    ) {
      return
    }
    let tabId = paneKey !== physicalPaneKey ? parsedPaneKey.tabId : reportedTabId
    const fields = normalizeRemoteEnvelopeFields(envelope)
    const { hostTurnEnd, claudeSettledRequests, ...envelopeFields } = fields
    const {
      hookEventName,
      source,
      opensTurn,
      worktreeId: reportedWorktreeId,
      providerSession,
      agentPresence
    } = envelopeFields
    const worktreeId = this.parts.rowFiling.workspaceFor(
      paneKey,
      reportedWorktreeId,
      trimmedConnectionId
    )
    if (worktreeId === null) {
      return
    }
    if (envelope.statusUnavailable === true && envelope.payload === null) {
      this.clearUnavailableStatus(paneKey, envelope, source, worktreeId, trimmedConnectionId)
      return
    }
    const evidenceObservedAt = resolveRemoteEvidenceObservedAt(envelope)
    if (evidenceObservedAt === null) {
      return
    }
    const shownRow = this.parts.rows.get(paneKey)
    const validatedPayload = resolveStatedPayload(envelope, fields, shownRow, trimmedConnectionId)
    if (!validatedPayload) {
      return
    }
    if (contradictsOmpSource(envelope, source, validatedPayload.agentType)) {
      return
    }
    // Later restatements are matched on worktree and session, so one that omits either must not clear it.
    const restatedRow = envelope.restatesClientRow === true ? shownRow : undefined
    // Restore shed fields only against a matching digest and turn; a restated row supplies that turn.
    const normalizedPayload = restoreShedStatusFields(
      validatedPayload,
      envelope.shedFields,
      shownRow?.payload,
      hookEventName ? fields.toolAgentId : undefined
    )
    if (
      envelope.providerSessionOnly === true &&
      !agentPresence?.ended &&
      !isValidPiProviderSessionOnly(providerSession, normalizedPayload.agentType) &&
      !reportsOnlyClaudeModel({ hookEventName, payload: normalizedPayload })
    ) {
      return
    }
    // Older relays omit source; canonical OMP identity preserves boundary provenance.
    const effectiveSource =
      source ??
      (envelope.source === undefined && validatedPayload.agentType === 'omp' ? 'omp' : undefined)
    const remoteRootProof = this.parts.relaySessions.rootProof(
      trimmedConnectionId,
      physicalPaneKey,
      envelope.agentPresence
    )
    const retainedLaunchTokenHash = envelope.launchToken?.trim()
      ? undefined
      : this.parts.retainedLaunches.hashFor(paneKey, {
          worktreeId,
          connectionId: trimmedConnectionId
        })
    const decision = this.parts.paneGate.decideHook(paneKey, {
      source: effectiveSource,
      rawSource: envelope.source,
      hookEventName,
      isReplay: envelope.isReplay === true,
      hasExplicitPrompt: envelope.hasExplicitPrompt === true,
      opensTurn,
      launchToken: envelope.launchToken,
      payloadAgentType: normalizedPayload.agentType,
      agentPresence,
      shownRow,
      // Relays strip unproven processes, so a missing process is not proof the host is rootless.
      remoteRooted: remoteRootProof.rooted === true,
      retainedLaunchTokenHash
    })
    const { disposition: statusDisposition, liftRestartTokenFence } = decision
    if (statusDisposition === 'suppress') {
      return
    }
    const restartedAuthority =
      statusDisposition === 'restart' && effectiveSource === 'omp'
        ? this.parts.paneGate.restartRetired(paneKey)
        : undefined
    if (restartedAuthority && restartedAuthority.paneKey !== paneKey) {
      paneKey = restartedAuthority.paneKey
      tabId = parsePaneKey(paneKey)?.tabId
    }
    const previousStatus = this.parts.rows.get(paneKey)
    const statedPayload = settleRelayedClaudeCompact(
      normalizedPayload,
      { ...envelopeFields, paneKey, connectionId: trimmedConnectionId },
      previousStatus,
      this.parts.rows.state.claudeConsumedCompactPromptIdByPaneKey
    )
    if (!statedPayload) {
      return
    }
    const applyClaudeBackgroundWork =
      statedPayload.agentType === 'claude' &&
      typeof envelope.claudeRunningNonAgentTask === 'boolean' &&
      (envelope.isReplay !== true || !this.parts.observedPanes.has(paneKey))
    warnOnHookEnvOrVersionMismatch(this.parts.rows.state, {
      version: envelope.version,
      env: envelope.env,
      expectedEnv: this.parts.run.env
    })
    const owner = !providerSession && restatedRow?.providerSession ? restatedRow : envelope
    const event: IncomingAgentHookEvent = {
      ...envelopeFields,
      ...hostTurnEnd,
      ...remoteRootProof,
      ...(liftRestartTokenFence ? { liftRestartTokenFence } : {}),
      ...(claudeSettledRequests ? { claudeSettledRequests } : {}),
      paneKey,
      source: effectiveSource,
      ...(restartedAuthority?.authorityRestartId
        ? { authorityRestartId: restartedAuthority.authorityRestartId }
        : {}),
      hostTurnRevision: normalizeHostTurnRevision(envelope.hostTurnRevision),
      launchToken: owner.launchToken,
      tabId,
      worktreeId: worktreeId ?? restatedRow?.worktreeId,
      connectionId: trimmedConnectionId,
      hasExplicitPrompt: envelope.hasExplicitPrompt === true ? true : undefined,
      providerSession:
        this.withKnownPermissionMode(paneKey, envelopeFields) ?? restatedRow?.providerSession,
      providerSessionOnly: envelope.providerSessionOnly === true ? true : undefined,
      isReplay: envelope.isReplay === true ? true : undefined,
      claudeRunningNonAgentTask:
        typeof envelope.claudeRunningNonAgentTask === 'boolean'
          ? envelope.claudeRunningNonAgentTask
          : undefined,
      codexRosterAuthority: this.parts.relaySessions.codexRosterAuthority(
        trimmedConnectionId,
        statedPayload,
        envelope.shedFields
      ),
      payload: statedPayload
    }
    if (statusDisposition === 'restart') {
      this.parts.observations.rebind(paneKey)
    } else {
      this.parts.launchAuthority.observe(event)
    }
    const tasks = this.parts.rows.state.claudeRunningNonAgentTasksByPaneKey
    const applied = this.parts.applier.apply(event, {
      onAccepted: () => {
        if (applyClaudeBackgroundWork) {
          if (envelope.claudeRunningNonAgentTask) {
            tasks.set(paneKey, [])
          } else {
            tasks.delete(paneKey)
          }
        }
        this.parts.modelWaits.observeRemoteHook(event)
      },
      origin: 'hook',
      observedAt: evidenceObservedAt,
      landHeldStop: (held) =>
        this.parts.applier.apply(held, { origin: 'hook', observedAt: evidenceObservedAt })
    })
    observeLiveWslHook(applied, previousStatus, event.isReplay, trimmedConnectionId)
  }
}
