import { optionCatalogAgent } from '#shared/agent-session/options/option-catalog-agent'
import { parseAppSshPtyId } from '#shared/remote-runtime/ssh/ssh-pty-id'
import type { PtyLivenessVerdict } from '#shared/terminal/pty/lifecycle/pty-liveness-verdict'
import type { WorkerTerminalProcessExitProof } from '../../orchestration/terminal-authority/release/worker-terminal-process-exit-proof'
import { ClosingPtyFence } from '../../session-tabs/terminal-retirement/closing-pty-fence'
import { ExpiredSshPaneLeases } from '../../session-lifecycle/projection/expired-ssh-pane-leases'
import type { ResolvedWorktree } from '../../workspaces/catalog/runtime-worktree-path-identity'
import { PtyExecutionContexts } from '../launch/pty-execution-contexts'
import { ProjectTerminalSpawnAdmission } from '../stop/project-terminal-spawn-admission'
import { WorktreeTerminalLeases } from '../stop/worktree-terminal-leases'
import { getPtyTerminalState, getTerminalState } from '../wait/terminal-wait-results'
import { DaemonLaunchNotes } from './daemon-launch-note'
import { EndpointReattachWait } from './endpoint-reattach-wait'
import { PtyInventoryReader } from './inventory/pty-inventory-reader'
import { MainDaemonAttachments } from './main-daemon-attachments'
import { PtyControllerListings } from './pty-controller-listings'
import { PtyExitListeners } from './pty-exit-listeners'
import type { PtyHost, PtyHostDeps } from './pty-host-contract'
import { PtyLiveness } from './pty-liveness'
import { PtyRegistrationClaims } from './pty-registration-claims'
import type {
  PtyControllerInventory,
  PtyInventoryRefreshOptions,
  RuntimePtyController
} from './runtime-pty-controller-contract'

export class PtyHostPart implements PtyHost {
  ptyController: RuntimePtyController | null = null
  ptyControllerGeneration = 0

  readonly ptyLiveness: PtyLiveness
  readonly ptyRegistrationClaims: PtyRegistrationClaims
  readonly closingPtys = new ClosingPtyFence()
  readonly ptyExecutionContexts: PtyExecutionContexts
  readonly mainDaemonAttachments = new MainDaemonAttachments({
    isAttachableLocalSession: (ptyId) => {
      if (this.ptyRegistrationClaims.isPending(ptyId) || parseAppSshPtyId(ptyId)) {
        return false
      }
      const pty = this.deps.records.ptysById.get(ptyId)
      return pty !== undefined && pty.connectionId === null && pty.connected
    },
    hasMainTerminalState: (ptyId) =>
      this.deps.screens().headlessTerminals.has(ptyId) ||
      this.deps.screens().prefersProviderSnapshot(ptyId),
    forgetAttachScreen: (ptyId) =>
      this.deps.screens().headlessRetention.attachScreens.delete(ptyId),
    attachProvider: (ptyId) => this.ptyController?.attach?.(ptyId) ?? null
  })
  readonly endpointReattachWait: EndpointReattachWait
  readonly expiredSshPaneLeases = new ExpiredSshPaneLeases({
    getStore: () => this.deps.host.store,
    getLeaves: () => this.deps.records.leaves.values(),
    getPtys: () => this.deps.records.ptysById,
    paneOf: (pty) => this.deps.records.paneOfPty(pty)
  })
  readonly ptyExitListeners = new PtyExitListeners({
    hasRecord: (ptyId) => this.deps.records.ptysById.has(ptyId),
    isKnownExited: (ptyId) => this.isPtyKnownExited(ptyId),
    getLifecycleGeneration: (ptyId) => this.deps.records.ptyGenerations.of(ptyId)
  })
  readonly daemonLaunchNotes = new DaemonLaunchNotes({
    getPtyController: () => this.ptyController,
    getPty: (ptyId) => this.deps.records.ptysById.get(ptyId),
    getLeavesForPty: (ptyId) => this.deps.records.getLeavesForPty(ptyId),
    watchLaunchComposer: (ptyId, agent) =>
      this.deps.startupPrompts().watchLaunchComposer(ptyId, agent),
    readLaunchedAgentForeground: (ptyId, agent, exact) =>
      this.deps.agents().readLaunchedAgentForeground(ptyId, agent, exact),
    retireLaunch: (ptyId, confirmedExit) => {
      this.deps.orchestration.retirePtyAgentLaunchAuthority(ptyId, confirmedExit)
      const pty = this.deps.records.ptysById.get(ptyId)
      if (pty) {
        pty.foregroundAgent = null
      }
      this.deps.tabs().touchMobileSessionSnapshotsForPty(ptyId)
    },
    retireLaunchlessAgent: (paneKey) =>
      this.deps.orchestration.retireHookAuthority(paneKey, { launchRetired: true })
  })

  readonly terminalLeases = new WorktreeTerminalLeases((event) =>
    this.deps.events.emitClientEvent(event)
  )
  readonly projectSpawnAdmission = new ProjectTerminalSpawnAdmission(
    () => this.deps.host.store,
    this.terminalLeases
  )
  /** Closed by an update's last census until the stop; every spawn lease passes it. */
  readonly terminalUpdateAdmission = this.projectSpawnAdmission.updates

  private readonly stopRequestedPtyIds = new Set<string>()
  private readonly wslDistroByPtyId = new Map<string, string>()
  private readonly ptyControllerListings = new PtyControllerListings(() => this.ptyController)
  private readonly inventoryReader: PtyInventoryReader

  constructor(private readonly deps: PtyHostDeps) {
    const { records } = deps
    this.ptyLiveness = new PtyLiveness(records.terminalIdentity, {
      hasPane: (ptyId) => records.leafExistsForPty(ptyId),
      recheckAgentPresence: (ptyId) => deps.workers().recheckHookAgentPresenceForPty(ptyId),
      exitedPtyReplaced: (ptyId) => deps.pruning().resetStateLeftByExitedProcess(ptyId),
      statusChanged: (ptyId) => this.refreshSidebarPty(ptyId)
    })
    this.ptyRegistrationClaims = new PtyRegistrationClaims(this.ptyLiveness)
    this.ptyExecutionContexts = new PtyExecutionContexts(
      records.terminalIdentity,
      this.wslDistroByPtyId,
      this.ptyRegistrationClaims,
      records.terminalCwds,
      {
        hasScreen: (ptyId) => deps.screens().headlessTerminals.has(ptyId),
        disposeScreen: (ptyId) => deps.screens().headlessRetention.dispose(ptyId),
        rebuildScreen: (ptyId) => deps.screens().headlessReplacement.replace(ptyId)
      }
    )
    this.endpointReattachWait = new EndpointReattachWait(
      this.mainDaemonAttachments,
      records.ptyGenerations
    )
    this.inventoryReader = new PtyInventoryReader(deps, this, this.ptyControllerListings)
  }

  // The connection to whatever runs the terminals.
  setPtyController(controller: RuntimePtyController | null): void {
    // Why: CLI terminal writes must go through the main-owned PTY registry
    // instead of tunneling back through renderer IPC, or live handles could
    // drift from the process they are supposed to control during reloads.
    if (this.ptyController !== controller) {
      this.ptyControllerGeneration++
      this.ptyController = controller
    }
  }

  setLocalPtyProviderStartupAwaiter(awaiter: (() => Promise<void>) | null): void {
    this.deps.queries().restoredTerminals.setProviderStartupAwaiter(awaiter)
  }

  getTerminalSize(ptyId: string): { cols: number; rows: number } | null {
    return this.ptyController?.getSize?.(ptyId) ?? null
  }

  /** Live local daemon sessions with no ingested bytes need attachment; existing headless state or snapshot reconciliation means attach already began. */
  isKnownUnattachedLocalDaemonPty(ptyId: string): boolean {
    return this.mainDaemonAttachments.isKnownUnattachedLocal(ptyId)
  }

  acquireWorktreeTerminalSpawn(
    ...spawn: Parameters<ProjectTerminalSpawnAdmission['acquire']>
  ): ReturnType<ProjectTerminalSpawnAdmission['acquire']> {
    return this.projectSpawnAdmission.acquire(...spawn)
  }

  // Which terminals run, as their hosts list them.
  readControllerInventory(
    resolvedWorktrees: ResolvedWorktree[],
    targetWorktreeId: string | null = null,
    deadline?: number,
    connectionId?: string | null,
    retryStale = false,
    options?: PtyInventoryRefreshOptions
  ): Promise<PtyControllerInventory | null> {
    return this.inventoryReader.read({
      resolvedWorktrees,
      targetWorktreeId,
      deadline,
      connectionId,
      isStaleRetry: retryStale,
      options
    })
  }

  async refreshEveryWorkspaceInventory(): ReturnType<PtyHost['refreshEveryWorkspaceInventory']> {
    const { catalog, host } = this.deps
    // Project-group folder workspaces are not in the worktree map; they resolve on their own.
    const workspaces = [
      ...(await catalog.getResolvedWorktreeMap()).values(),
      ...(host.store?.getFolderWorkspaces() ?? []).map((folder) =>
        catalog.folderWorkspaceToResolvedWorktree(folder)
      )
    ]
    const inventory = await this.deps
      .registry()
      .refreshRecordsWithInventory(workspaces, null, undefined, null)
    return inventory && { ...inventory, workspaceIds: new Set(workspaces.map(({ id }) => id)) }
  }

  invalidateInventory(
    ptyId: string,
    connectionId = this.deps.records.ptysById.get(ptyId)?.connectionId
  ): void {
    this.ptyControllerListings.invalidateForPty(ptyId, connectionId)
  }

  readonly hasOwnedPtyCandidate: PtyHost['hasOwnedPtyCandidate'] = (...args) =>
    this.deps.sessions().sessionPtyOwnership.worktreeHasCandidate(...args)
  readonly recentlyExpiredSshTabIds: PtyHost['recentlyExpiredSshTabIds'] = () =>
    this.expiredSshPaneLeases.collectTabIdsByWorktree()

  hasLocalAgentPty(agent: string): boolean {
    const isAgent = (launched: string | null | undefined): boolean =>
      launched ? optionCatalogAgent(launched) === agent : false
    return [...this.deps.records.ptysById.values()].some(
      (pty) =>
        !pty.connectionId &&
        !pty.isWsl &&
        pty.connected &&
        (isAgent(pty.launchAgent) || isAgent(pty.foregroundAgent))
    )
  }

  // Whether a terminal is alive.
  markPtyLivenessUnverifiable(...args: Parameters<PtyLiveness['markUnverifiable']>): void {
    this.ptyLiveness.markUnverifiable(...args)
  }

  markPtyLivenessLive(ptyId: string, observedNoLaterThan?: number): void {
    this.ptyLiveness.markLive(ptyId, observedNoLaterThan)
  }

  getPtyLivenessVerdict(ptyId: string): PtyLivenessVerdict | null {
    return this.ptyLiveness.verdict(ptyId)
  }

  isPtyKnownExited(ptyId: string): boolean {
    const pty = this.deps.records.ptysById.get(ptyId)
    if (pty) {
      // Disconnected can mean dropped relay contact; only exited state ends watching.
      return getPtyTerminalState(pty) === 'exited'
    }
    // Graph leaves can outlive or precede PTY records; consult both so dead-terminal waits cannot hang.
    return this.deps.records
      .getLeavesForPty(ptyId)
      .some((leaf) => getTerminalState(leaf) === 'exited')
  }

  subscribeToPtyExit(ptyId: string, listener: () => void): () => void {
    return this.ptyExitListeners.subscribe(ptyId, listener)
  }

  waitForPtyExitRecord(ptyId: string, timeoutMs: number): Promise<boolean> {
    return this.ptyExitListeners.waitForRecord(ptyId, timeoutMs)
  }

  inspectTerminalProcessIncarnationLiveness(
    ...process: Parameters<WorkerTerminalProcessExitProof['inspectLiveness']>
  ): ReturnType<WorkerTerminalProcessExitProof['inspectLiveness']> {
    return this.deps.workers().workerExitProof.inspectLiveness(...process)
  }

  recordInProcessPtyExit(processIncarnation: string): void {
    this.deps.workers().workerExitProof.recordInProcessExit(processIncarnation)
  }

  // Stops asked for and not yet carried out.
  markPtyStopRequested(ptyId: string, source?: 'operator'): void {
    this.deps.records.intentionalPtyStops.noteStopRequest(ptyId, source)
    const pty = this.deps.records.ptysById.get(ptyId)
    if (pty && !pty.connected) {
      pty.endedOutput = null // Closing an ended terminal releases what it printed.
    }
    this.stopRequestedPtyIds.add(ptyId) // Exit codes alone cannot identify operator closes (STA-4603).
    this.refreshSidebarPty(ptyId)
  }

  clearPtyStopRequest(ptyId: string): void {
    this.forgetPtyStopRequest(ptyId)
    this.refreshSidebarPty(ptyId)
  }

  forgetPtyStopRequest(ptyId: string): void {
    this.stopRequestedPtyIds.delete(ptyId)
  }

  isPtyStopRequested(ptyId: string): boolean {
    return this.stopRequestedPtyIds.has(ptyId)
  }

  // The WSL distro a terminal runs in.
  wslDistroOf(ptyId: string): string | undefined {
    return this.wslDistroByPtyId.get(ptyId)
  }

  isLocalWslPty(ptyId: string): boolean {
    const pty = this.deps.records.ptysById.get(ptyId)
    return this.wslDistroByPtyId.has(ptyId) || !!pty?.isWsl || !!pty?.wslDistro
  }

  setWslDistro(ptyId: string, distro: string): void {
    this.wslDistroByPtyId.set(ptyId, distro)
  }

  forgetWslDistro(ptyId: string): void {
    this.wslDistroByPtyId.delete(ptyId)
  }

  private refreshSidebarPty(ptyId: string): void {
    this.deps.sidebar().sidebarFacts?.workspaceActivity.refreshPty(ptyId)
  }
}
