import {
  admitLegacyAgentStatus,
  clearPaneProcessCacheState
} from '../../../shared/agent-hook-listener/listener-state'

import { AGENT_STATUS_2A_CURRENT_PRODUCER_MODE } from '../../../shared/agent-status/transport/agent-status-legacy-adapter'

import { pickParsedAgentStatusPayload } from '../../../shared/agent-status/contracts/agent-status-types'
import type { EnrichedAgentHookEventPayload } from './server-types'
import { AgentHookServerAuthorityFences } from './server-authority-fences'
import { endedPresenceOf } from './agent-exit-evidence'
import type { LaunchResumeIdentityEvent } from './launch-resume-identity-event'
import { agentProviderSessionsEqual } from '../../../shared/agent-session/lifecycle/resume/agent-provider-session-equality'
import { agentPaneSleepStatus } from '../../../shared/agent-status/lifecycle/agent-pane-sleep-status'
import { parsePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import { AGENT_STATUS_HYDRATE_MAX_AGE_MS } from '../../../shared/agent-status/contracts/agent-status-freshness'
import { outlivesPaneCommand } from './pane-agent-identity'

export abstract class AgentHookServerPaneSleep extends AgentHookServerAuthorityFences {
  abstract dropStatusEntry(paneKey: string, options?: { preserveResumeIdentity?: boolean }): void

  /** Reconcile saved rows once the workspace can answer which panes still exist. */
  pruneUnplacedPanes(): void {
    const ttlCutoff = Date.now() - AGENT_STATUS_HYDRATE_MAX_AGE_MS
    for (const [paneKey, entry] of this.state.lastStatusByPaneKey) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the server caches enriched accepted rows, while the listener contract exposes their base shape.
      const row = entry as EnrichedAgentHookEventPayload
      // Unknown placement keeps a live row; an unsaved one is gone at the next restart anyway.
      if (this.terminalPaneLifecycle?.isPlaced(row) !== false) {
        continue
      }
      if (row.paneSleep) {
        this.retirePaneAuthority(paneKey)
        this.subscribers.emitPaneCleared({ paneKey })
      } else if (row.receivedAt < ttlCutoff && !row.structuredHost) {
        this.dropStatusEntry(paneKey, { preserveResumeIdentity: false })
      } else if (
        row.payload.state === 'done' &&
        row.payload.agentType &&
        row.payload.agentType !== 'unknown' &&
        row.connectionId === null &&
        !row.structuredHost &&
        !row.providerSessionOnly &&
        !this.runtimeObservedStatusPaneKeys.has(paneKey) &&
        parsePaneKey(paneKey)
      ) {
        // A sibling PTY can keep the tab live after this leaf vanished. Keep its resume identity.
        this.dropStatusEntry(paneKey)
      }
    }
  }

  retireSleepingPaneOnSpawn(
    paneKey: string,
    resumed?: Pick<LaunchResumeIdentityEvent, 'agentType' | 'providerSession'>
  ): void {
    const resolved = this.paneKeyAliases.resolve(paneKey)
    const row = this.state.lastStatusByPaneKey.get(resolved) as
      | EnrichedAgentHookEventPayload
      | undefined
    // Only a live or tmux row can be shared; a saved record never is, so a plain spawn reads none.
    if (this.paneAgentIdentity(resolved, null)?.executionHost === 'shared') {
      this.dropStatusEntry(resolved, { preserveResumeIdentity: false })
      this.subscribers.emitPaneCleared({ paneKey: resolved })
      return
    }
    if (!row?.paneSleep) {
      return
    }
    // A dropped resume leaves a shell; only the same conversation keeps its accepted turn.
    if (
      resumed &&
      row.payload.agentType === resumed.agentType &&
      agentProviderSessionsEqual(resumed.agentType, row.providerSession, resumed.providerSession)
    ) {
      const {
        paneSleep: _paneSleep,
        agentPresence: _presence,
        terminalHandle: _handle,
        ...accepted
      } = row
      const rest = {
        ...accepted,
        evidenceObservedAt: Date.now(),
        observation: this.rowTiming.stamp(accepted, 'launch', Date.now())
      }
      admitLegacyAgentStatus(
        this.state,
        'main-status-cleanup',
        rest,
        AGENT_STATUS_2A_CURRENT_PRODUCER_MODE
      )
      this.commitStatusRowMutation(row, rest)
      this.statusPersistence.schedule()
      this.notifyStatusChangeListeners()
      this.subscribers.agentStatus?.({ ...rest, isReplay: true })
    } else {
      this.dropStatusEntry(resolved, { preserveResumeIdentity: false })
      this.subscribers.emitPaneCleared({ paneKey: resolved })
    }
    // The sleep-time exit belongs to the process that the spawn replaces.
    this.forgetAgentExit(resolved)
  }

  /** The physical stop changes presence, never the accepted completion or its clocks. */
  settleTerminalPaneSleep(paneKey: string, ptyId: string, incarnationId?: string): boolean {
    const resolved = this.paneKeyAliases.resolve(paneKey)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this server stores enriched accepted rows in the listener's base-typed cache.
    const legacy = this.state.lastStatusByPaneKey.get(resolved) as
      | EnrichedAgentHookEventPayload
      | undefined
    const live = legacy ?? this.tmuxStatus.selectedStatus(resolved)
    if (
      live?.paneSleep?.ptyId === ptyId &&
      (!live.paneSleep.incarnationId ||
        !incarnationId ||
        live.paneSleep.incarnationId === incarnationId)
    ) {
      return true
    }
    if (
      this.terminalPaneLifecycle?.ownsProcess(resolved, ptyId, incarnationId) !== true ||
      this.terminalPaneLifecycle.isReversibleStop(ptyId, incarnationId) !== true
    ) {
      return false
    }
    // Only a reversible stop of the pane's own process reads its saved conversation.
    const identity = this.paneAgentIdentity(resolved)
    const previous: EnrichedAgentHookEventPayload | undefined =
      live ??
      (identity
        ? {
            paneKey: resolved,
            tabId: identity.status.tabId,
            worktreeId: identity.status.worktreeId,
            connectionId: identity.status.connectionId,
            receivedAt: identity.status.receivedAt,
            stateStartedAt: identity.status.stateStartedAt,
            ...(identity.status.visibleStateStartedAt !== undefined
              ? { visibleStateStartedAt: identity.status.visibleStateStartedAt }
              : {}),
            providerSession: identity.status.providerSession,
            payload: pickParsedAgentStatusPayload(identity.status)
          }
        : undefined)
    if (
      !previous ||
      !identity ||
      identity.ended ||
      this.terminalPaneLifecycle.isPlaced(previous) !== true
    ) {
      return false
    }
    // Keep shared ownership through provider cleanup, so later exit reconciliation cannot recover
    // the stale saved record as a pane-owned agent and falsely interrupt its surviving process.
    if (outlivesPaneCommand(identity)) {
      return true
    }
    const {
      launchToken: _launchToken,
      programStatus: _programStatus,
      programStatusOnly: _programStatusOnly,
      toolUseId: _toolUseId,
      toolAgentId: _toolAgentId,
      terminalHandle: _terminalHandle,
      providerSessionOnly: _providerSessionOnly,
      retainedForLiveness: _retainedForLiveness,
      ...accepted
    } = previous
    const {
      toolName: _toolName,
      toolInput: _toolInput,
      interactivePrompt: _interactivePrompt,
      subagents: _subagents,
      claudeTaskWakeupPending: _wakeup,
      workingMode: _workingMode,
      ...payload
    } = previous.payload
    // Sleep cut an unfinished turn short; that reads Interrupted, never a completion.
    const now = Date.now()
    const midTurn = previous.payload.state !== 'done' && previous.providerSessionOnly !== true
    const row: EnrichedAgentHookEventPayload = {
      ...accepted,
      // Sleep stops the attached client, not the job its daemon runs.
      ...(previous.attachedFrom
        ? { providerSession: undefined, executionHost: undefined, attachedFrom: undefined }
        : {}),
      ...(midTurn ? { stateStartedAt: now, visibleStateStartedAt: now } : {}),
      payload: agentPaneSleepStatus(
        {
          ...payload,
          state: identity.status.state,
          ...(identity.status.sessionBoundary ? { sessionBoundary: true } : {})
        },
        now
      ),
      paneSleep: { ptyId, ...(incarnationId ? { incarnationId } : {}) },
      agentPresence: endedPresenceOf(previous)
    }
    if (midTurn) {
      // The cut-off turn's producer records belong to the stopped process.
      clearPaneProcessCacheState(this.state, resolved)
    }
    this.programStatusFacets.delete(resolved)
    this.hookSilenceRechecks.cancel(resolved)
    this.tmuxStatus.clearPane(resolved)
    if (
      !admitLegacyAgentStatus(
        this.state,
        'main-status-cleanup',
        row,
        AGENT_STATUS_2A_CURRENT_PRODUCER_MODE
      )
    ) {
      return false
    }
    this.commitStatusRowMutation(previous, row)
    this.statusPersistence.schedule()
    this.notifyStatusChangeListeners()
    // A lifecycle annotation is not another completed turn.
    this.subscribers.agentStatus?.({ ...row, isReplay: true })
    return true
  }
}
