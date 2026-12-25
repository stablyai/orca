import type { AgentProcessIdentity } from '../../../shared/agent-status/process/agent-process-presence'
import { AgentHookServerStateContract } from './server-state-contract'

import type { createServer } from 'node:http'

import {
  createHookListenerState,
  canAdmitLegacyAgentStatusEntry,
  type HookListenerState
} from '../../../shared/agent-hook-listener/listener-state'
import {
  createHookTransportInterferenceTracker,
  describeHookTransportInterference,
  type HookTransportInterferenceReport
} from '../../../shared/agent-hook-listener/transport/agent-hook-transport-interference'
import {
  AgentStatusObservationSequencer,
  createAgentStatusAuthorityId
} from '../../../shared/agent-status/contracts/agent-status-observation'
import type { AgentHookEventPayload } from '../../../shared/agent-hook-listener/listener-event'

import { AGENT_STATUS_2A_CURRENT_PRODUCER_MODE } from '../../../shared/agent-status/transport/agent-status-legacy-adapter'
import type { EnrichedAgentHookEventPayload } from './server-types'
import { CanonicalStatusRows } from './canonical-status-rows'
import { PaneKeyAliases } from './pane-key-aliases'
import { StatusSubscribers } from './status-subscribers'
import { LaunchAuthority } from './launch-authority'
import { PaneRetirementFences } from './pane-retirement-fences'
import { PaneStatusGate } from './pane-status-gate'
import { LastStatusRestore } from './last-status-restore'
import { LastStatusDocument } from './last-status-document'
import { StatusPersistence } from './status-persistence'
import { StatusRowTiming } from './status-row-timing'
import { RevisionedMap } from './revisioned-map'
import type { TerminalModelWait } from './terminal-model-waits'
import { forgetAgentExit, type AgentExitEvidence } from './agent-exit-evidence'
import { paneAgentIdentity, type PaneAgentIdentity } from './pane-agent-identity'
import { cliWriterTopology } from './cli-writer-observation'
import { toAgentStatusIpcPayload } from './server-status-identity'
import type { SleepingAgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-resume'

export abstract class AgentHookServerState extends AgentHookServerStateContract {
  protected terminalPaneLifecycle: {
    /** Answers the record that was saved when the agent quit. */
    retireSavedRecord?(paneKey: string, exitedAt: number): SleepingAgentSessionRecord | undefined
    readSavedRecord?(paneKey: string): SleepingAgentSessionRecord | undefined
    /** True where the host proves the shell alone; null where it cannot tell (remote). */
    confirmProcessExit?(paneKey: string, agent: string): Promise<boolean | null>
    /** The host's word that the pane's shell holds its PTY alone, whatever launch it ran; null
     *  where the host gives none (remote, Windows), so a command mark stands as on main. */
    confirmShellAlone?(paneKey: string, agent?: string): Promise<boolean | null>
    /** The command line of the agent in the pane's foreground; null where the host can't read it. */
    readForegroundCommandLine?(paneKey: string, agent: string): Promise<string | null>
    /** The pane's agent ended, proven: its process gone, its shell alone, or its own end hook. `process`: the
     *  ended local agent's own, when known. */
    agentExited?(paneKey: string, process?: AgentProcessIdentity): void
    /** Claude waited on its model this long with no hook; true keeps the stopwatch running. */
    modelWaitElapsed?(paneKey: string, wait: TerminalModelWait): Promise<boolean>
    ownsProcess(paneKey: string, ptyId: string, incarnationId?: string): boolean
    isStopping(paneKey: string): boolean
    isReversibleStop(ptyId: string, incarnationId?: string): boolean
    isPlaced(row: EnrichedAgentHookEventPayload): boolean | undefined
  } | null = null

  setTerminalPaneLifecycle(
    lifecycle: NonNullable<AgentHookServerState['terminalPaneLifecycle']>
  ): void {
    this.terminalPaneLifecycle = lifecycle
  }

  /** An idle agent's row outlives the TTL while its pane is placed; until placement is readable,
   *  the prune after binding decides. */
  protected placementKeepsRow(row: EnrichedAgentHookEventPayload): boolean {
    return !this.terminalPaneLifecycle || this.terminalPaneLifecycle.isPlaced(row) === true
  }

  /** Which agent conversation this pane holds; see paneAgentIdentity. A null `savedRecord` was
   *  already read and found absent, so it isn't read again. */
  paneAgentIdentity(
    paneKey: string,
    passedRecord?: SleepingAgentSessionRecord | null,
    worktreeId = passedRecord?.worktreeId
  ): PaneAgentIdentity | null {
    let savedRecord = passedRecord ?? undefined
    const resolved = this.paneKeyAliases.resolve(paneKey)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this server stores enriched accepted rows in the listener's base-typed cache.
    const legacy = this.state.lastStatusByPaneKey.get(resolved) as
      | EnrichedAgentHookEventPayload
      | undefined
    const row = legacy ?? this.tmuxStatus.selectedStatus(resolved)
    if (!row && passedRecord === undefined) {
      savedRecord = this.terminalPaneLifecycle?.readSavedRecord?.(resolved)
    }
    worktreeId ??= savedRecord?.worktreeId
    const exit =
      this.agentExitedAtByPaneKey.get(resolved) ?? this.agentExitedAtByPaneKey.get(paneKey)
    const identity = paneAgentIdentity({
      paneKey: resolved,
      ...(row ? { row: toAgentStatusIpcPayload(this.programStatusFacets.stitch(row)) } : {}),
      ...(savedRecord ? { savedRecord } : {}),
      ...(worktreeId ? { worktreeId } : {}),
      ...(exit ? { exitedAt: exit.at } : {}),
      // A crash can save the ended row before its exit; the row then answers alone.
      exitKeptResume: exit ? exit.resumeKept === true : row?.agentPresence?.resumeKept === true,
      ended: row?.agentPresence?.ended === true
    })
    const presence = row?.connectionId === null ? row.agentPresence : undefined
    const running = presence?.process && !presence.ended
    return identity
      ? {
          ...identity,
          ...(running && presence.suspended ? { suspended: true as const } : {}),
          ...(this.statusHooksEnabled &&
          running &&
          !presence.suspended &&
          presence.sessionOwner &&
          presence.agent === row?.payload.agentType &&
          !identity.ended &&
          !identity.status.paneSleep &&
          !identity.status.restoredUnconfirmed
            ? { sessionOwner: presence.process }
            : {}),
          // A shared host's conversation never leaves a saved record, so one is the pane's.
          executionHost: row ? (legacy ? cliWriterTopology(row) : 'shared') : 'pane-owned',
          ...(row?.attachedFrom ? { attachedClient: true as const } : {})
        }
      : null
  }

  /** A stopping pane's agent keeps its row for the sleep gate, whatever shape it rests in. */
  protected preservesStoppingAgent(paneKey: string): boolean {
    // A saved record never rests in sleep, so only a stopping pane reads one.
    const stopping = this.terminalPaneLifecycle?.isStopping(paneKey) === true
    const identity = this.paneAgentIdentity(paneKey, stopping ? undefined : null)
    return (
      identity !== null && !identity.ended && (identity.status.paneSleep !== undefined || stopping)
    )
  }
  protected canWriteLegacyStatusRow(entry: AgentHookEventPayload): boolean {
    return canAdmitLegacyAgentStatusEntry(
      this.state,
      'main-status-update',
      entry,
      AGENT_STATUS_2A_CURRENT_PRODUCER_MODE
    )
  }

  protected readonly canonicalStatus = new CanonicalStatusRows()
  protected readonly paneKeyAliases = new PaneKeyAliases()
  /** Proven exits outlive the rows they reconcile. */
  protected readonly agentExitedAtByPaneKey = new RevisionedMap<string, AgentExitEvidence>(() =>
    this.statusPersistence.savesChanges()
  )

  /** A successor or worker attach invalidates the old agent's exit. */
  forgetAgentExit(paneKey: string): void {
    const forgotten = forgetAgentExit(this.agentExitedAtByPaneKey, paneKey)
    if (
      forgetAgentExit(this.agentExitedAtByPaneKey, this.paneKeyAliases.resolve(paneKey)) ||
      forgotten
    ) {
      this.statusPersistence.schedule()
    }
  }
  /** An exit recorded before a launch belongs to the process that launch replaced. */
  forgetAgentExitBefore(paneKey: string, launchedAt: number): void {
    if ((this.agentExitedAtByPaneKey.get(paneKey)?.at ?? Infinity) < launchedAt) {
      this.forgetAgentExit(paneKey)
    }
  }
  protected server: ReturnType<typeof createServer> | null = null
  protected port = 0
  protected token = ''
  // Detect cross-talk between dev and packaged hook endpoints.
  protected env = 'production'
  protected statusHooksEnabled = true
  protected statusHookGeneration = 0
  protected readonly subscribers = new StatusSubscribers()
  // Hydration and spool replay belong to the owner lifetime, not each transport bind attempt.
  protected ownerStateInitialized = false
  // Runtime handles survive pane remints; this in-memory index owns no rows.
  protected paneKeyByTerminalHandle = new Map<string, string>()
  protected state: HookListenerState = createHookListenerState({
    nextListingOrder: this.canonicalStatus.nextListingOrder,
    isCanonicalPaneKey: (paneKey) => this.canonicalStatus.subjectsByPane.has(paneKey),
    ...this.legacyRowHooks,
    onMutation: (key, before, after) => this.statusPersistence.noteRow(key, before, after)
  })
  protected get legacyRowHooks(): Parameters<typeof createHookListenerState>[0] {
    return {}
  }
  protected transportInterference = createHookTransportInterferenceTracker(
    (report: HookTransportInterferenceReport) => {
      console.warn(describeHookTransportInterference(report))
      this.subscribers.transportInterference?.(report)
    }
  )
  // Hydrated work is UI continuity, not current-runtime liveness evidence.
  protected runtimeObservedStatusPaneKeys = new Set<string>()
  protected readonly launchAuthority = new LaunchAuthority(
    this.state.lastStatusByPaneKey,
    (paneKey) => this.paneKeyAliases.resolve(paneKey),
    () => this.statusPersistence.savesChanges()
  )
  protected readonly paneFences = new PaneRetirementFences(
    this.state.lastStatusByPaneKey,
    this.paneKeyAliases
  )
  protected readonly paneGate = new PaneStatusGate(this.state, this.paneKeyAliases, this.paneFences)
  protected connectionTimestampWatermarkById = new Map<string, number>()
  protected readonly lastStatusRestore: LastStatusRestore = new LastStatusRestore({
    state: this.state,
    aliases: this.paneKeyAliases,
    authority: this.launchAuthority,
    exits: this.agentExitedAtByPaneKey,
    connectionWatermarks: this.connectionTimestampWatermarkById,
    placementKeepsRow: (row) => this.placementKeepsRow(row)
  })
  protected readonly statusPersistence: StatusPersistence = new StatusPersistence({
    statusHooksEnabled: () => this.statusHooksEnabled,
    authority: this.launchAuthority,
    exits: this.agentExitedAtByPaneKey,
    document: new LastStatusDocument({
      rows: this.state.lastStatusByPaneKey,
      authority: this.launchAuthority,
      exits: this.agentExitedAtByPaneKey,
      placementKeepsRow: (row) => this.placementKeepsRow(row),
      turnBootOf: (row) => this.lastStatusRestore.turnBootOf(row)
    })
  })
  // Main sequences HTTP, relay and OSC observations for local, WSL and SSH panes.
  protected readonly observations = new AgentStatusObservationSequencer(
    createAgentStatusAuthorityId('main-agent-hooks')
  )
  protected readonly rowTiming = new StatusRowTiming(
    this.state.lastStatusByPaneKey,
    this.observations
  )
}
