import { clearPaneProcessCacheState } from '#shared/agent-hook-listener/listener-state'
import { agentProviderSessionsEqual } from '#shared/agent-session/lifecycle/resume/agent-provider-session-equality'
import { pickParsedAgentStatusPayload } from '#shared/agent-status/contracts/agent-status-types'
import { agentPaneSleepStatus } from '#shared/agent-status/lifecycle/agent-pane-sleep-status'
import { endedPresenceOf } from '../exits/agent-exit-evidence'
import type { AgentExits } from '../exits/agent-exits'
import type { LaunchResumeIdentityEvent } from '../ingest/launch-resume-identity-event'
import type { TmuxPaneStatus } from '../ingest/tmux-pane-status'
import type { StatusPersistence } from '../persistence/status-persistence'
import type { PaneProgramStatus } from '../program-status/pane-program-status'
import type { PaneWaitReasons } from '../wait-reason/pane-wait-reasons'
import type { HookStatusRows } from '../rows/hook-status-rows'
import type { StatusPublisher } from '../rows/status-publisher'
import type { StatusRowCommits } from '../rows/status-row-commits'
import type { StatusRowRemoval } from '../rows/status-row-removal'
import type { StatusRowTiming } from '../rows/status-row-timing'
import type { EnrichedAgentHookEventPayload } from '../rows/status-row-types'
import type { StatusSubscribers } from '../rows/status-subscribers'
import { outlivesPaneCommand } from './pane-agent-identity'
import type { PaneAgents } from './pane-agents'
import type { PaneKeyAliases } from './pane-key-aliases'
import type { TerminalPaneHost } from './terminal-pane-host'

/** Puts a finished pane's status to sleep when its PTY is stopped on purpose, and wakes it on respawn. */
export class PaneSleep {
  constructor(
    private readonly parts: {
      rows: HookStatusRows
      aliases: Pick<PaneKeyAliases, 'resolve'>
      agents: Pick<PaneAgents, 'identityOf'>
      tmuxStatus: Pick<TmuxPaneStatus, 'selectedStatus' | 'clearPane'>
      terminals: Pick<TerminalPaneHost, 'lifecycle'>
      exits: Pick<AgentExits, 'forget'>
      rowTiming: Pick<StatusRowTiming, 'stamp'>
      programStatus: Pick<PaneProgramStatus, 'endForSleep' | 'heldStops'>
      waitReasons?: Pick<PaneWaitReasons, 'forget'>
      removal: Pick<StatusRowRemoval, 'drop'>
      commits: Pick<StatusRowCommits, 'commit'>
      persistence: Pick<StatusPersistence, 'schedule'>
      publisher: Pick<StatusPublisher, 'republishAsReplay'>
      subscribers: Pick<StatusSubscribers, 'emitPaneCleared'>
    }
  ) {}

  /** A new process took the pane: its slept row ends, or keeps the turn of the conversation it resumes. */
  endOnSpawn(
    paneKey: string,
    resumed?: Pick<LaunchResumeIdentityEvent, 'agentType' | 'providerSession'>
  ): void {
    const resolved = this.parts.aliases.resolve(paneKey)
    this.parts.waitReasons?.forget(resolved)
    const row = this.parts.rows.get(resolved)
    // Only a live or tmux row can be shared; a saved record never is, so a plain spawn reads none.
    if (this.parts.agents.identityOf(resolved, null)?.executionHost === 'shared') {
      this.parts.removal.drop(resolved, { preserveResumeIdentity: false })
      this.parts.subscribers.emitPaneCleared({ paneKey: resolved })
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
        observation: this.parts.rowTiming.stamp(accepted, 'launch', Date.now())
      }
      this.parts.rows.write(rest, 'main-status-cleanup')
      this.parts.commits.commit(row, rest)
      this.parts.persistence.schedule()
      this.parts.publisher.republishAsReplay(rest)
    } else {
      this.parts.removal.drop(resolved, { preserveResumeIdentity: false })
      this.parts.subscribers.emitPaneCleared({ paneKey: resolved })
    }
    // The sleep-time exit belongs to the process that the spawn replaces.
    this.parts.exits.forget(resolved)
  }

  /** The physical stop changes presence, never the accepted completion or its clocks. */
  settle(paneKey: string, ptyId: string, incarnationId?: string): boolean {
    const resolved = this.parts.aliases.resolve(paneKey)
    this.parts.programStatus.heldStops.land(resolved)
    const reported = this.parts.rows.get(resolved)
    const live = reported ?? this.parts.tmuxStatus.selectedStatus(resolved)
    if (
      live?.paneSleep?.ptyId === ptyId &&
      (!live.paneSleep.incarnationId ||
        !incarnationId ||
        live.paneSleep.incarnationId === incarnationId)
    ) {
      return true
    }
    if (
      this.parts.terminals.lifecycle?.ownsProcess(resolved, ptyId, incarnationId) !== true ||
      this.parts.terminals.lifecycle.isReversibleStop(ptyId, incarnationId) !== true
    ) {
      return false
    }
    // Only a reversible stop of the pane's own process reads its saved conversation.
    const identity = this.parts.agents.identityOf(resolved)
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
            providerSession: identity.status.providerSession,
            payload: pickParsedAgentStatusPayload(identity.status)
          }
        : undefined)
    if (
      !previous ||
      !identity ||
      identity.ended ||
      this.parts.terminals.lifecycle.isPlaced(previous) !== true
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
      waitReason: _waitReason,
      waitReasonOnly: _waitReasonOnly,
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
      ...(midTurn ? { stateStartedAt: now } : {}),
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
      clearPaneProcessCacheState(this.parts.rows.state, resolved)
    }
    this.parts.programStatus.endForSleep(resolved)
    this.parts.waitReasons?.forget(resolved)
    this.parts.tmuxStatus.clearPane(resolved)
    if (!this.parts.rows.write(row, 'main-status-cleanup')) {
      return false
    }
    this.parts.commits.commit(previous, row)
    this.parts.persistence.schedule()
    // A lifecycle annotation is not another completed turn.
    this.parts.publisher.republishAsReplay(row)
    return true
  }
}
