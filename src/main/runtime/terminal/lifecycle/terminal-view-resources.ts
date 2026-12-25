import type { TerminalSizeControl } from '../layout/terminal-size-control'
import type { MobileDisplayModes } from '../layout/mobile-display-modes'
import type { SidebarFacts } from '../../sidebar-inputs/sidebar-facts'
import { optionCatalogAgent } from '../../../../shared/agent-session/options/option-catalog-agent'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { RuntimePtyForegroundAgent } from './runtime-pty-foreground-agent'
import type { RuntimeTerminalDriverState } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type {
  TerminalIdentityRawInputs,
  TerminalIdentityReadContext
} from '../query/terminal-identity-read-context'
import type { CrewRuntimeReaders } from '../../orchestration/crew/crew-runtime-watch'
import { createCrewNotifiedTerminalIdentity } from '../identity/terminal-identity-crew-notice'
import { OrcaRuntimeWithStopRequestedPtyIds } from '../../construction/runtime-service-state'
import { RuntimeSubscriptionRegistry } from '../../client/runtime-subscription-registry'
import { RuntimeMobileNotificationController } from '../../push/notifications/runtime-mobile-notification-controller'
import type {
  RuntimeHeadlessTerminal,
  RuntimePtyTitleTrackerEntry,
  RuntimePtyWorktreeRecord,
  RuntimeLeafRecord
} from '../records/runtime-terminal-state-records'
import { isOwnerPty, isTeammatePty, ptysVisibleTo, teammateOfPtyId } from '../records/pty-audience'
import type { PersonWorkspaceRef } from '../../../../shared/workspace/identity/person-workspace-key'
import type { TabPerson } from '../../../bots/team-share/teammate-rules'
import type { TerminalKittyKeyboardModeTracker } from '../../../../shared/terminal/protocol/input-modes/terminal-kitty-keyboard-mode-tracker'
import type { createAgentStatusOscProcessor } from '../../../../shared/agent-status/transport/agent-status-osc'
import { RuntimeTerminalViewSubscribers } from '../view/runtime-terminal-view-subscribers'
import { ProviderTerminalBuffers } from '../output/provider-terminal-buffers'
import { TerminalScreens } from '../output/terminal-screens'
import { TerminalCwdTracker } from '../output/terminal-cwd-tracker'
import { MainDaemonAttachments } from './main-daemon-attachments'
import { parseAppSshPtyId } from '../../../../shared/remote-runtime/ssh/ssh-pty-id'
import type { HostTerminalUsage } from '../../../../shared/terminal/runtime-policy/terminal-limit-policy'
import type { PreScannedEscapeBoundary } from '../../../ipc/pty/delivery/pty-escape-boundary'
import { PtyLiveness } from './pty-liveness'
import { PtyRegistrationClaims } from './pty-registration-claims'
import { PtyLifecycleGenerations } from './pty-lifecycle-generations'
import { TerminalLineCursors } from '../output/terminal-line-cursors'
import { TerminalHandleRetirement } from '../identity/terminal-handle-retirement'
import { TerminalHandles } from '../identity/terminal-handles'
import { ProviderTerminalHandles } from '../identity/provider-terminal-handles'
import { PaneStartFacts } from '../surface/pane-start-facts'
import { PtyOutputSequences } from '../output/pty-output-sequences'
import { PtyEscapeTails } from '../output/pty-escape-tails'

export abstract class OrcaRuntimeWithFitOverrideListeners extends OrcaRuntimeWithStopRequestedPtyIds {
  abstract readonly sidebarFacts: SidebarFacts | null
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

  protected abstract leafExistsForPty(ptyId: string): boolean
  protected abstract recheckHookAgentPresenceForPty(ptyId: string): Promise<unknown>
  protected abstract deliverPendingMessagesForPty(ptyId: string): void

  protected readonly ptyLiveness = new PtyLiveness(this.terminalIdentity, {
    hasPane: (ptyId) => this.leafExistsForPty(ptyId),
    recheckAgentPresence: (ptyId) => this.recheckHookAgentPresenceForPty(ptyId),
    statusChanged: (ptyId) => this.sidebarFacts?.workspaceActivity.refreshPty(ptyId)
  })
  /** `ref` is the terminal whose title changed or the pane key whose start facts did. */
  protected abstract markPaneLiveTitlesDirty(ref: string): void

  protected readonly paneStarts = new PaneStartFacts((ref) => this.markPaneLiveTitlesDirty(ref))

  protected readonly ptyRegistrationClaims = new PtyRegistrationClaims(this.ptyLiveness)
  protected readonly ptyGenerations = new PtyLifecycleGenerations()

  protected readonly terminalLineCursors = new TerminalLineCursors(this.terminalIdentity)
  protected readonly terminalHandleRetirement = new TerminalHandleRetirement(
    this.terminalIdentity,
    this.terminalWaiters
  )
  protected readonly terminalHandles = new TerminalHandles(
    this.terminalIdentity,
    {
      runtimeId: this.runtimeId,
      getLeavesForPty: (ptyId) => this.getLeavesForPty(ptyId),
      paneOf: (pty) => this.paneOfPty(pty),
      sleptHandleOf: (leaf) => this.sleptLeafHandles.handleOf(leaf),
      deliverPendingMail: (ptyId) => this.deliverPendingMessagesForPty(ptyId)
    },
    this.terminalLineCursors,
    this.terminalHandleRetirement
  )
  protected readonly providerTerminalHandles = new ProviderTerminalHandles(
    this.terminalIdentity,
    {
      getLeavesForPty: (ptyId) => this.getLeavesForPty(ptyId),
      releaseStoppedName: (ptyId, handle) => this.sleptAgents.releaseStoppedName(ptyId, handle)
    },
    this.terminalHandles,
    this.terminalHandleRetirement
  )

  protected issueHandle(leaf: RuntimeLeafRecord, context?: TerminalIdentityReadContext): string {
    return this.terminalHandles.issueLeaf(leaf, context)
  }

  protected issuePtyHandle(
    pty: RuntimePtyWorktreeRecord,
    context?: TerminalIdentityReadContext
  ): string {
    return this.terminalHandles.issuePty(pty, context)
  }

  protected getExistingTerminalHandlesForPtyId(ptyId: string): string[] {
    return this.terminalHandles.existingForPty(ptyId)
  }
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

  protected abstract readonly terminalSizes: TerminalSizeControl

  protected readonly subscriptions = new RuntimeSubscriptionRegistry()

  protected readonly mobileNotifications = new RuntimeMobileNotificationController()

  protected wslDistroByPtyId = new Map<string, string>()

  protected titleObservationSequence = 0

  protected headlessTerminals = new Map<string, RuntimeHeadlessTerminal>()

  protected readonly outputSequences = new PtyOutputSequences()

  protected providerSnapshotPreferredPtys = new Set<string>()

  protected providerModeTrackersByPtyId = new Map<string, TerminalKittyKeyboardModeTracker>()

  abstract getTerminalSize(ptyId: string): { cols: number; rows: number } | null

  protected readonly providerBuffers = new ProviderTerminalBuffers({
    getController: () => this.ptyController,
    getLifecycleGeneration: (ptyId) => this.ptyGenerations.of(ptyId),
    isCurrentGeneration: (ptyId, generation) => this.ptyGenerations.isCurrent(ptyId, generation),
    adoptModeTracker: (ptyId, tracker) => this.providerModeTrackersByPtyId.set(ptyId, tracker),
    translateSequence: (ptyId, value) => this.outputSequences.translateSnapshot(ptyId, { value }),
    preferTrackedLastTitle: (ptyId, snapshot) =>
      this.terminalTitles.preferForSnapshot(ptyId, snapshot)
  })

  protected readonly terminalScreens = new TerminalScreens(
    {
      getModel: (ptyId) => this.headlessTerminals.get(ptyId),
      prefersProvider: (ptyId) => this.providerSnapshotPreferredPtys.has(ptyId),
      isHydrating: (ptyId) => this.headlessHydrationState.get(ptyId) === 'pending',
      getTrackedMode: (ptyId) => this.providerModeTrackersByPtyId.get(ptyId),
      getLifecycleGeneration: (ptyId) => this.ptyGenerations.of(ptyId),
      isCurrentGeneration: (ptyId, generation) => this.ptyGenerations.isCurrent(ptyId, generation),
      getOutputSequence: (ptyId) => this.getPtyOutputSequence(ptyId),
      getSize: (ptyId) => this.getTerminalSize(ptyId)
    },
    this.providerBuffers
  )

  /** Forgets the provider frame facts of a PTY whose screen restarts or ends. */
  protected forgetProviderVisibleState(ptyId: string): void {
    this.terminalScreens.forgetProviderFrame(ptyId)
    this.restoredAgentDialogs.forget(ptyId)
  }

  // OSC 9999 status frames can span PTY chunks.
  protected agentStatusOscProcessorsByPtyId = new Map<
    string,
    ReturnType<typeof createAgentStatusOscProcessor>
  >()

  // Track every title in order so coalesced working-to-idle transitions and stale-working timers match renderer behavior (#1083).
  protected ptyTitleTrackersByPtyId = new Map<string, RuntimePtyTitleTrackerEntry>()

  // Seed Command Code detection from launch commands; banners cover user-typed launches.
  protected terminalSpawnCommandsByPtyId = new Map<string, string>()

  // Carry split OSC titles across chunks, including SSH buffering, before feeding the title tracker.
  protected oscTitleScanTailByPtyId = new Map<string, string>()

  // One partial-escape tail per PTY serves headless emulation and renderer delivery alike.
  protected readonly escapeTails = new PtyEscapeTails()

  /** Consume the escape-boundary transition pre-scanned by the just-finished onPtyData call for this chunk. */
  consumeLastPtyEscapeBoundary(ptyId: string, data: string): PreScannedEscapeBoundary | undefined {
    return this.escapeTails.consumeLastBoundary(ptyId, data)
  }

  // OSC 7 carries live host cwd for relative mobile file taps.
  protected readonly terminalCwds = new TerminalCwdTracker({
    getPty: (ptyId) => this.ptysById.get(ptyId),
    getWslDistro: (ptyId) => this.wslDistroByPtyId.get(ptyId)
  })

  // Guard one hydration per PTY: pending serializes live writes, done includes skipped attempts.
  protected headlessHydrationState = new Map<string, 'pending' | 'done'>()

  protected abstract readonly mobileDisplayModes: MobileDisplayModes

  // Explicit Desktop width pins keyed by stable paneKey so sleep/wake and restarts preserve them.
  protected pinnedDesktopDisplayModePaneKeys = new Set<string>()

  protected restorePinnedDesktopDisplayMode(ptyId: string, paneKey: string | null): void {
    if (paneKey && this.pinnedDesktopDisplayModePaneKeys.has(paneKey)) {
      this.mobileDisplayModes.restorePinnedDesktop(ptyId)
    }
  }

  protected forgetPinnedDesktopDisplayModes(
    paneKeys: Iterable<string | null>,
    shouldKeep?: (paneKey: string) => boolean
  ): void {
    for (const paneKey of paneKeys) {
      if (paneKey && !shouldKeep?.(paneKey)) {
        this.pinnedDesktopDisplayModePaneKeys.delete(paneKey)
      }
    }
  }

  protected readonly mainDaemonAttachments = new MainDaemonAttachments({
    isAttachableLocalSession: (ptyId) => {
      if (this.ptyRegistrationClaims.isPending(ptyId) || parseAppSshPtyId(ptyId)) {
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
    releaseScreenIdle: (ptyId, inFront) => this.releaseScreenIdle(ptyId, inFront),
    pendingAttach: (ptyId) => this.mainDaemonAttachments.pending(ptyId),
    finishDelayedSnapshot: (ptyId, changed) => {
      if (this.mobileSessionTabListeners.size > 0) {
        this.mobileSessionTabsAgentStatusHeartbeat.observeSemanticTitle(ptyId)
      }
      if (!changed) {
        this.touchMobileSessionSnapshotsForPty(ptyId)
      }
    }
  })

  // Remote xterms own query replies; ref-count streams and retain suppression through mobile soft-leave grace.
  protected readonly terminalViewSubscribers = new RuntimeTerminalViewSubscribers({
    notifyPresenceChanged: (ptyId) => this.notifyRemoteTerminalViewPresenceChanged(ptyId),
    hasMobileSubscribers: (ptyId) => this.terminalSizes.phones.isActive(ptyId),
    ensureProviderAttach: (ptyId) => this.mainDaemonAttachments.ensure(ptyId)
  })

  /** The window hears of a terminal's driver only for a terminal it shows. */
  protected notifyWindowOfTerminalDriver(ptyId: string, next: RuntimeTerminalDriverState): void {
    if (this.isOwnerPtyId(ptyId)) {
      this.notifier?.terminalDriverChanged(ptyId, next)
    }
  }
}
