import { optionCatalogAgent } from '../../../../shared/agent-session/options/option-catalog-agent'
import type { EndpointLoss } from '../output/provider-sequence-reconciliation'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { RuntimePtyForegroundAgent } from './runtime-pty-foreground-agent'
import {
  noteCommittedCliAgentLaunch,
  type CliLaunch
} from '../../../agent-hooks/installation/first-cli-launch-hook-notice'
import type { AgentHookNotice } from '../../../../shared/agent-hook-listener/configuration/agent-hook-notice'
import type { RuntimeTerminalDriverState } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type {
  TerminalIdentityRawInputs,
  TerminalIdentityReadContext
} from '../query/terminal-identity-read-context'
import type { CrewRuntimeReaders } from '../../orchestration/crew/crew-runtime-watch'
import { createCrewNotifiedTerminalIdentity } from '../identity/terminal-identity-crew-notice'
import type { WaitBlockedCheckState } from '../wait/wait-blocked-check-state'
import { OrcaRuntimeWithStopRequestedPtyIds } from '../../construction/runtime-service-state'
import { RuntimeSubscriptionRegistry } from '../../client/runtime-subscription-registry'
import { RuntimeMobileNotificationController } from '../../push/notifications/runtime-mobile-notification-controller'
import type {
  ProviderBufferAcquisition,
  RuntimeHeadlessTerminal,
  RuntimePtyTitleTrackerEntry,
  RuntimePtyWorktreeRecord,
  RuntimeVisibleTerminalState
} from '../records/runtime-terminal-state-records'
import { isOwnerPty, isTeammatePty, ptysVisibleTo, teammateOfPtyId } from '../records/pty-audience'
import type { PersonWorkspaceRef } from '../../../../shared/workspace/identity/person-workspace-key'
import type { TabPerson } from '../../../bots/team-share/teammate-rules'
import type { TerminalKittyKeyboardModeTracker } from '../../../../shared/terminal/protocol/input-modes/terminal-kitty-keyboard-mode-tracker'
import type { PtyProviderBufferSnapshot } from '../../../providers/pty/provider-contract'
import type { createAgentStatusOscProcessor } from '../../../../shared/agent-status/transport/agent-status-osc'
import { RuntimeTerminalViewSubscribers } from '../view/runtime-terminal-view-subscribers'
import { MainDaemonAttachments } from './main-daemon-attachments'
import { parseAppSshPtyId } from '../../../../shared/remote-runtime/ssh/ssh-pty-id'
import type { HostTerminalUsage } from '../../../../shared/terminal/runtime-policy/terminal-limit-policy'
import {
  advancePartialEscapeTailWithState,
  GROUND_PARTIAL_ESCAPE_TAIL_STATE,
  type PartialEscapeTailState
} from '../../../../shared/terminal/protocol/escape/terminal-partial-escape-tail'
import type { PreScannedEscapeBoundary } from '../../../ipc/pty/delivery/pty-escape-boundary'

export abstract class OrcaRuntimeWithFitOverrideListeners extends OrcaRuntimeWithStopRequestedPtyIds {
  protected readonly terminalIdentity = createCrewNotifiedTerminalIdentity(this.crewChanges)
  hasLocalAgentPty(agent: string): boolean {
    for (const pty of this.ptysById.values()) {
      if (
        !pty.connectionId &&
        !pty.isWsl &&
        pty.connected &&
        ((pty.launchAgent && optionCatalogAgent(pty.launchAgent) === agent) ||
          (pty.foregroundAgent && optionCatalogAgent(pty.foregroundAgent) === agent))
      ) {
        return true
      }
    }
    return false
  }

  protected readonly ptysById = this.terminalIdentity.ptys
  readonly handles = this.terminalIdentity.handles
  /** The live terminals `viewer` sees (`ptysVisibleTo`): an owner-facing reader's view of the
   *  registry, by id. */
  ptysVisibleTo(viewer: TabPerson): ReadonlyMap<string, RuntimePtyWorktreeRecord> {
    return ptysVisibleTo(viewer, this.ptysById)
  }
  /** Whether a terminal is the owner's, by its record or else its minted id (`isOwnerPty`). */
  isOwnerPtyId(ptyId: string): boolean {
    return isOwnerPty(ptyId, this.ptysById.get(ptyId))
  }
  /** Whether a terminal is known to be a teammate's own (`isTeammatePty`). */
  isTeammatePtyId(ptyId: string): boolean {
    return isTeammatePty(ptyId, this.ptysById.get(ptyId))
  }
  /** The teammate whose own terminal a handle names (`teammateOfPtyId`). Its PTY binding outlives a
   *  window graph reload, so no reload hides it. */
  teammateOfTerminalHandle(handle: string): PersonWorkspaceRef | null {
    const ptyId = this.handles.get(handle)?.ptyId ?? this.terminalIdentity.firstReversePtyId(handle)
    return ptyId ? teammateOfPtyId(ptyId, this.ptysById.get(ptyId)) : null
  }
  protected readonly handleByLeafKey = this.terminalIdentity.leafHandles
  protected readonly handleByPtyId = this.terminalIdentity.reverse
  protected readonly handleByPtyIncarnation = this.terminalIdentity.incarnations
  protected readonly syntheticTerminalHandles = this.terminalIdentity.synthetic
  /** What a terminal's own spawn reported of its host's terminals; asks no host. */
  getSpawnHostTerminalUsage(handle: string): HostTerminalUsage | undefined {
    const ptyId = this.handles.get(handle)?.ptyId
    return ptyId ? this.ptysById.get(ptyId)?.spawnHostTerminalUsage : undefined
  }
  protected get leaves() {
    return this.terminalIdentity.leaves
  }
  protected get tabs() {
    return this.terminalIdentity.tabs
  }
  protected get graphSequence() {
    return this.terminalIdentity.graphSequence
  }
  protected get rendererGraphEpoch() {
    return this.terminalIdentity.rendererGraphEpoch
  }

  abstract getLiveTerminalPaneKey(
    handle: string,
    context?: TerminalIdentityReadContext
  ): string | null
  abstract createTerminalIdentityRawInputs(): TerminalIdentityRawInputs
  abstract createTerminalIdentityReadContext(
    inputs?: TerminalIdentityRawInputs
  ): TerminalIdentityReadContext

  abstract getNestedWorkerMaxDepth(): number
  abstract readAgentStatusOfPanes(paneKeys: readonly string[]): AgentStatusIpcPayload[]

  protected crewRuntimeReaders(): CrewRuntimeReaders {
    return {
      getNestedWorkerMaxDepth: this.getNestedWorkerMaxDepth.bind(this),
      getOrchestrationDispatchAuthority: this.getOrchestrationDispatchAuthority.bind(this),
      getLiveTerminalPaneKey: this.getLiveTerminalPaneKey.bind(this),
      getTerminalWorktreeIdForHandle: this.getTerminalWorktreeIdForHandle.bind(this),
      getTerminalProcessIncarnation: this.getTerminalProcessIncarnation.bind(this),
      getTerminalHandleForPaneKey: this.getTerminalHandleForPaneKey.bind(this),
      getPaneKeyForTerminalHandle: this.getPaneKeyForTerminalHandle.bind(this),
      getTerminalPaneKey: this.getTerminalPaneKey.bind(this),
      getOrchestrationFleetAgentStatusSnapshot:
        this.getOrchestrationFleetAgentStatusSnapshot.bind(this),
      readAgentStatusOfPanes: (paneKeys) => this.readAgentStatusOfPanes(paneKeys),
      createTerminalIdentityRawInputs: this.createTerminalIdentityRawInputs.bind(this),
      createTerminalIdentityReadContext: this.createTerminalIdentityReadContext.bind(this),
      orchestrationSenderNames: this.orchestrationSenderNames
    }
  }

  protected abstract notifyRemoteTerminalViewPresenceChanged(ptyId: string): void

  // Notify mobile when desktop restores fit, including disconnect and exit paths.
  protected fitOverrideListeners = new Map<
    string,
    Set<
      (event: {
        mode: 'mobile-fit' | 'remote-desktop-fit' | 'desktop-fit'
        cols: number
        rows: number
      }) => void
    >
  >()

  protected readonly subscriptions = new RuntimeSubscriptionRegistry()

  protected readonly mobileNotifications = new RuntimeMobileNotificationController()

  protected readonly pairedRendererSessionOwnedPtyIds = new Set<string>()

  protected wslDistroByPtyId = new Map<string, string>()

  protected titleObservationSequence = 0

  protected headlessTerminals = new Map<string, RuntimeHeadlessTerminal>()

  protected ptyOutputSequenceById = new Map<string, number>()

  protected providerSequenceInitializedPtys = new Set<string>()

  protected providerSequenceOffsetByPtyId = new Map<string, number>()

  /** PTYs awaiting provider-offset re-anchor after endpoint loss, oldest loss first. */
  protected providerSequenceEndpointLossesByPtyId = new Map<string, EndpointLoss[]>()

  /** The daemon's output count when main reattached to a running process, in the daemon's numbering. */
  protected reattachedProviderSequenceByPtyId = new Map<string, number>()

  protected providerSnapshotPreferredPtys = new Set<string>()

  protected providerModeTrackersByPtyId = new Map<string, TerminalKittyKeyboardModeTracker>()

  protected providerModeSnapshotScansByPtyId = new Map<
    string,
    { tracker: TerminalKittyKeyboardModeTracker; pendingCaptures: number }
  >()

  protected providerBufferAcquisitionsByPtyId = new Map<
    string,
    { ansi?: ProviderBufferAcquisition; visible?: ProviderBufferAcquisition }
  >()

  protected providerVisibleStateByPtyId = new Map<string, RuntimeVisibleTerminalState>()

  protected providerVisibleStateReadsByPtyId = new Map<
    string,
    { generation: number; promise: Promise<RuntimeVisibleTerminalState | null> }
  >()

  protected providerVisibleRetryAtByPtyId = new Map<string, number>()

  /** PTYs whose screen has shown no agent dialog since this runtime attached; their restored permission waits are spent. */
  protected restoredAgentDialogRuledOutPtys = new Set<string>()

  protected providerSnapshotsWithLiveModeTransition = new WeakSet<PtyProviderBufferSnapshot>()

  /** Forgets the provider frame facts of a PTY whose screen restarts or ends. */
  protected forgetProviderVisibleState(ptyId: string): void {
    this.providerVisibleStateByPtyId.delete(ptyId)
    this.providerVisibleRetryAtByPtyId.delete(ptyId)
    this.restoredAgentDialogRuledOutPtys.delete(ptyId)
  }

  protected ptyLifecycleGenerationById = new Map<string, number>()

  protected nextPtyLifecycleGeneration = 1

  // Coalesce tail scans without losing the final chunk in a burst.
  protected waitBlockedCheckStateByPtyId = new Map<string, WaitBlockedCheckState>()

  // OSC 9999 status frames can span PTY chunks.
  protected agentStatusOscProcessorsByPtyId = new Map<
    string,
    ReturnType<typeof createAgentStatusOscProcessor>
  >()

  // PTYs whose last OSC 7501 facet dies with the program; their exit must clear it.
  protected liveProgramStatusFacetPtyIds = new Set<string>()

  // Track every title in order so coalesced working-to-idle transitions and stale-working timers match renderer behavior (#1083).
  protected ptyTitleTrackersByPtyId = new Map<string, RuntimePtyTitleTrackerEntry>()

  // Seed Command Code detection from launch commands; banners cover user-typed launches.
  protected terminalSpawnCommandsByPtyId = new Map<string, string>()

  // Carry split OSC titles across chunks, including SSH buffering, before feeding the title tracker.
  protected oscTitleScanTailByPtyId = new Map<string, string>()

  // Shared per-PTY partial-escape tail for headless emulation and renderer delivery boundary tracking.
  protected ptyEscapeTailByPtyId = new Map<string, PartialEscapeTailState>()

  // Single-slot handoff from synchronous onPtyData into the immediately following acceptPtyDataForRenderer call.
  protected lastPtyEscapeBoundary:
    | ({ ptyId: string; data: string } & PreScannedEscapeBoundary)
    | null = null

  protected clearPtyEscapeTail(ptyId: string): void {
    this.ptyEscapeTailByPtyId.delete(ptyId)
    if (this.lastPtyEscapeBoundary?.ptyId === ptyId) {
      this.lastPtyEscapeBoundary = null
    }
  }

  /** Advance the per-PTY partial-escape tail once and cache its boundary transition for immediate delivery handoff. */
  protected advancePtyEscapeTailForChunk(
    ptyId: string,
    data: string
  ): { before: string; after: string } {
    const previous = this.ptyEscapeTailByPtyId.get(ptyId) ?? GROUND_PARTIAL_ESCAPE_TAIL_STATE
    const next = advancePartialEscapeTailWithState(previous.tail, data)
    if (next.tail.length > 0) {
      this.ptyEscapeTailByPtyId.set(ptyId, next)
    } else {
      this.ptyEscapeTailByPtyId.delete(ptyId)
    }
    this.lastPtyEscapeBoundary = {
      ptyId,
      data,
      beforeStatePrefix: previous.statePrefix,
      afterStatePrefix: next.statePrefix
    }
    return { before: previous.tail, after: next.tail }
  }

  /** Consume the escape-boundary transition pre-scanned by the just-finished onPtyData call for this chunk. */
  consumeLastPtyEscapeBoundary(ptyId: string, data: string): PreScannedEscapeBoundary | undefined {
    const cached = this.lastPtyEscapeBoundary
    if (cached === null || cached.ptyId !== ptyId || cached.data !== data) {
      return undefined
    }
    this.lastPtyEscapeBoundary = null
    return cached
  }

  // OSC 7 carries live host cwd for relative mobile file taps.
  protected osc7ScanTailByPtyId = new Map<string, string>()

  protected terminalCwdByPtyId = new Map<string, string>()

  protected terminalFileUriHostnameByPtyId = new Map<string, string>()

  // Guard one hydration per PTY: pending serializes live writes, done includes skipped attempts (docs/mobile-prefer-renderer-scrollback.md).
  protected headlessHydrationState = new Map<string, 'pending' | 'done'>()

  // Key transient fit overrides by stable PTY, not reissued handle; restart must drop them.
  protected terminalFitOverrides = new Map<
    string,
    {
      mode: 'mobile-fit'
      cols: number
      rows: number
      previousCols: number | null
      previousRows: number | null
      updatedAt: number
      clientId: string
    }
  >()

  // Desktop mode prevents mobile fit until a deliberate gesture; 'desktop-restore-hold' is cleared by explicit mobile open.
  protected mobileDisplayModes = new Map<string, 'auto' | 'desktop' | 'desktop-restore-hold'>()

  // Keep independent client records per PTY; subscribedAt selects restore baseline, lastActedAt selects the active viewport (docs/mobile-presence-lock.md).
  protected mobileSubscribers = new Map<
    string,
    Map<
      string,
      {
        clientId: string
        viewport: { cols: number; rows: number } | null
        wasResizedToPhone: boolean
        previousCols: number | null
        previousRows: number | null
        subscribedAt: number
        lastActedAt: number
      }
    >
  >()

  protected readonly mainDaemonAttachments = new MainDaemonAttachments({
    isAttachableLocalSession: (ptyId) => {
      if (this.pendingPtyRegistrationIncarnations.has(ptyId) || parseAppSshPtyId(ptyId)) {
        return false
      }
      const pty = this.ptysById.get(ptyId)
      return pty !== undefined && pty.connectionId === null && pty.connected
    },
    hasMainTerminalState: (ptyId) =>
      this.headlessTerminals.has(ptyId) || this.providerSnapshotPreferredPtys.has(ptyId),
    attachProvider: (ptyId) => this.ptyController?.attach?.(ptyId) ?? null
  })

  protected readonly ptyForegroundAgent = new RuntimePtyForegroundAgent({
    getController: () => this.ptyController,
    getPty: (ptyId) => this.ptysById.get(ptyId) ?? null,
    touchSnapshot: (ptyId) => this.touchMobileSessionSnapshotsForPty(ptyId),
    pendingAttach: (ptyId) => this.mainDaemonAttachments.pending(ptyId),
    typedInputRevision: (ptyId) => this.terminalRunFacts.readTypedInputRevision(ptyId),
    onTypedAgentLaunch: (ptyId, agent) => this.noteCliAgentLaunch(ptyId, agent, 'typed'),
    finishDelayedSnapshot: (ptyId, changed) => {
      if (this.mobileSessionTabListeners.size > 0) {
        this.mobileSessionTabsAgentStatusHeartbeat.observeSemanticTitle(ptyId)
      }
      if (!changed) {
        this.touchMobileSessionSnapshotsForPty(ptyId)
      }
    }
  })

  // Remote xterms own query replies; ref-count streams and retain suppression through mobile soft-leave grace (terminal-query-authority.md).
  protected readonly terminalViewSubscribers = new RuntimeTerminalViewSubscribers({
    notifyPresenceChanged: (ptyId) => this.notifyRemoteTerminalViewPresenceChanged(ptyId),
    hasMobileSubscribers: (ptyId) => (this.mobileSubscribers.get(ptyId)?.size ?? 0) > 0,
    ensureProviderAttach: (ptyId) => this.mainDaemonAttachments.ensure(ptyId)
  })

  /** A committed CLI agent launch, passed through; the first fresh local one shows the hooks notice. */
  noteCliAgentLaunch<A extends string | null>(ptyId: string, agent: A, launch: CliLaunch): A {
    const pty = this.ptysById.get(ptyId)
    const run = this.terminalRunFacts.read(ptyId, pty?.incarnationId)
    if (!pty?.connectionId && !this.wslDistroByPtyId.has(ptyId)) {
      if (!agent && launch !== 'typed' && run.freshSpawn) {
        // A new bare shell starts idle: an agent typed in it later is the user's own launch.
        this.ptyForegroundAgent.noteIdleShell(ptyId)
      }
      const send = (notice: AgentHookNotice) => this.notifier?.agentHookNotice?.(ptyId, notice)
      void noteCommittedCliAgentLaunch({ agent, launch, run, send })
    }
    return agent
  }

  /** The window hears of a terminal's driver only for a terminal it shows. */
  protected notifyWindowOfTerminalDriver(ptyId: string, next: RuntimeTerminalDriverState): void {
    if (this.isOwnerPtyId(ptyId)) {
      this.notifier?.terminalDriverChanged(ptyId, next)
    }
  }
}
