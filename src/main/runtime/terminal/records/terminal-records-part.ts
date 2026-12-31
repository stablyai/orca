import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import { everyHandleOf } from '../identity/every-terminal-handle'
import type { TerminalHandleLeaves } from '../identity/terminal-handle-leaves'
import { LeafPtyAbsence } from '../input/leaf-pty-absence'
import { vouchTerminalSpawn } from '../input/terminal-command-paint-record'
import { PtyLifecycleGenerations } from '../lifecycle/pty-lifecycle-generations'
import type { TerminalSpawnCommit } from '../lifecycle/terminal-run-facts'
import { TerminalRunFactsRegister } from '../lifecycle/terminal-run-facts'
import { TerminalListHostScope } from '../query/terminal-list-host-scope'
import { mainPaneRecordFacts } from '../surface/main-pane-record-change'
import { PaneStartFacts } from '../surface/pane-start-facts'
import { leafPaneKey } from './leaf-pane-key'
import { indexLeavesByPty } from './leaves-by-pty'
import type { NamedTerminals } from './named-terminals'
import type { PaneTerminals } from './pane-terminals'
import { isOwnerPty, isTeammatePty, ptysVisibleTo } from './pty-audience'
import { startReattachedOutputClock } from './reattached-terminal-clock'
import { runtimeLeafKey } from './runtime-leaf-record-projection'
import type { RuntimeLeafRecord, RuntimePtyWorktreeRecord } from './runtime-terminal-state-records'
import type { TerminalAddresses } from './terminal-addresses'
import type { TerminalIdentityReads } from './terminal-identity-reads'
import { createTerminalRecordControls } from './terminal-record-controls'
import type { TerminalRecords as Records, TerminalRecordsDeps } from './terminal-records-contract'

export class TerminalRecordsPart implements Records {
  readonly terminalIdentity: Records['terminalIdentity']
  readonly terminalWaiters: Records['terminalWaiters']
  readonly terminalLineCursors: Records['terminalLineCursors']
  readonly terminalHandleRetirement: Records['terminalHandleRetirement']
  readonly terminalHandles: Records['terminalHandles']
  readonly providerTerminalHandles: Records['providerTerminalHandles']
  readonly sleptLeafHandles: Records['sleptLeafHandles']
  readonly intentionalPtyStops: Records['intentionalPtyStops']
  readonly ptyExitFacts: Records['ptyExitFacts']
  readonly ptyPaneKeys: Records['ptyPaneKeys']
  readonly terminalSurfaceIdentity: Records['terminalSurfaceIdentity']
  readonly paneWaits: Records['paneWaits']
  readonly terminalTitles: Records['terminalTitles']
  readonly terminalCwds: Records['terminalCwds']
  readonly terminalResumeScopes: Records['terminalResumeScopes']
  readonly terminalRunFacts = new TerminalRunFactsRegister()
  readonly ptyGenerations = new PtyLifecycleGenerations()
  readonly leafPtyAbsence = new LeafPtyAbsence(() => this.deps.ptyHost().ptyController)
  readonly paneStarts = new PaneStartFacts((paneKey) => {
    this.releaseFinishedHandle(paneKey)
    this.deps.layout().markPaneLiveTitlesDirty(paneKey)
  })
  readonly terminalHostScope = new TerminalListHostScope({
    getStore: () => this.deps.host.store,
    tryGetExecutionHostIdForWorktree: (id) => this.deps.sessions().findExecutionHostId(id)
  })

  leavesByPtyId = new Map<string, readonly RuntimeLeafRecord[]>()
  readonly detachedPreAllocatedLeaves = new Map<string, RuntimeLeafRecord>()
  // Per-repo watermarks replace closed-pane fences while retaining stale-write protection.
  readonly topologyRevisionByRepo = new Map<string, number>()

  // Seed Command Code detection from launch commands; banners cover user-typed launches.
  private readonly terminalSpawnCommandsByPtyId = new Map<string, string>()
  private titleObservationSequence = 0
  private readonly panes: PaneTerminals
  private readonly named: NamedTerminals
  private readonly addresses: TerminalAddresses
  private readonly handleLeaves: TerminalHandleLeaves
  private readonly identityReads: TerminalIdentityReads

  constructor(private readonly deps: TerminalRecordsDeps) {
    const controls = createTerminalRecordControls(deps, (ptyId) => this.getLeavesForPty(ptyId))
    this.terminalIdentity = controls.terminalIdentity
    this.terminalWaiters = controls.terminalWaiters
    this.terminalLineCursors = controls.terminalLineCursors
    this.terminalHandleRetirement = controls.terminalHandleRetirement
    this.terminalHandles = controls.terminalHandles
    this.providerTerminalHandles = controls.providerTerminalHandles
    this.sleptLeafHandles = controls.sleptLeafHandles
    this.intentionalPtyStops = controls.intentionalPtyStops
    this.ptyExitFacts = controls.ptyExitFacts
    this.ptyPaneKeys = controls.ptyPaneKeys
    this.terminalSurfaceIdentity = controls.terminalSurfaceIdentity
    this.paneWaits = controls.paneWaits
    this.terminalTitles = controls.terminalTitles
    this.terminalCwds = controls.terminalCwds
    this.terminalResumeScopes = controls.terminalResumeScopes
    this.panes = controls.panes
    this.named = controls.named
    this.addresses = controls.addresses
    this.handleLeaves = controls.terminalHandleLeaves
    this.identityReads = controls.identityReads
  }

  get ptysById() {
    return this.terminalIdentity.ptys
  }
  get leaves() {
    return this.terminalIdentity.leaves
  }
  get windowTabs() {
    return this.terminalIdentity.tabs
  }
  get graphSequence() {
    return this.terminalIdentity.graphSequence
  }
  get handles() {
    return this.terminalIdentity.handles
  }
  get handleByLeafKey() {
    return this.terminalIdentity.leafHandles
  }
  get handleByPtyId() {
    return this.terminalIdentity.reverse
  }
  get handleByPtyIncarnation() {
    return this.terminalIdentity.incarnations
  }
  get watchPtyChanges() {
    return this.terminalIdentity.watchPtyChanges
  }

  readonly getLeafKey: Records['getLeafKey'] = runtimeLeafKey
  readonly makeRuntimePaneKey: Records['makeRuntimePaneKey'] = leafPaneKey

  // What a handle names.
  readonly getLivePtyForHandle: Records['getLivePtyForHandle'] = (...args) =>
    this.named.livePty(...args)
  readonly getLiveLeafForHandle: Records['getLiveLeafForHandle'] = (handle) =>
    this.named.liveLeaf(handle)
  readonly getTerminalPtyForHandle: Records['getTerminalPtyForHandle'] = (handle) => ({
    pty: this.named.pty(handle)
  })
  readonly getTerminalPtyIdForHandle: Records['getTerminalPtyIdForHandle'] = (handle) =>
    this.named.ptyId(handle)
  readonly getRetainedHandlePty: Records['getRetainedHandlePty'] = (handle) =>
    this.named.retainedPty(handle)
  readonly getExitWaitPtyForHandle: Records['getExitWaitPtyForHandle'] = (handle) => ({
    pty: this.named.exitWaitPty(handle)
  })
  readonly assertLiveTerminalHandleTargetsPty: Records['assertLiveTerminalHandleTargetsPty'] = (
    handle,
    expectedPtyId
  ) => this.named.assertNamesPty(handle, expectedPtyId)
  isTerminalLaunchStarting(handle: string, agent: TuiAgent): boolean {
    return this.named.isLaunchStarting(handle, agent)
  }
  resolveTerminalIdentity(handle: string) {
    return this.named.identityOf(handle)
  }
  readonly resolveLeafForHandle: Records['resolveLeafForHandle'] = (handle) =>
    this.handleLeaves.resolve(handle)
  readonly resolveLiveLeafForHandle: Records['resolveLiveLeafForHandle'] = (handle, context) =>
    this.handleLeaves.resolveLive(handle, context)

  // Where orchestration finds what a handle names.
  readonly getTerminalPaneKey: Records['getTerminalPaneKey'] = (handle, context) =>
    this.addresses.paneKeyOf(handle, context)
  readonly getLiveTerminalPaneKey: Records['getLiveTerminalPaneKey'] = (handle, context) =>
    this.addresses.livePaneKeyOf(handle, context)
  readonly getPaneKeyForTerminalHandle: Records['getPaneKeyForTerminalHandle'] = (...args) =>
    this.addresses.terminalPaneKeyOf(...args)
  readonly getTerminalWorktreeIdForHandle: Records['getTerminalWorktreeIdForHandle'] = (...args) =>
    this.addresses.worktreeIdOf(...args)
  readonly getTerminalProcessIncarnation: Records['getTerminalProcessIncarnation'] = (...args) =>
    this.addresses.processIncarnationOf(...args)
  readonly teammateOfTerminalHandle: Records['teammateOfTerminalHandle'] = (handle) =>
    this.addresses.teammateOf(handle)
  resolveTerminalHandleByProcessIncarnation(
    processIncarnation: string,
    serializedHostScope: string | null
  ): string | null {
    return this.addresses.handleOfProcess(processIncarnation, serializedHostScope)
  }

  // Which terminal a pane holds.
  readonly paneOfPty: Records['paneOfPty'] = (pty) => this.panes.of(pty)
  readonly captureTerminalPaneReader: Records['captureTerminalPaneReader'] = () =>
    this.panes.captureReader()
  readonly getPtyRecordForPaneKey: Records['getPtyRecordForPaneKey'] = (paneKey, context) =>
    this.panes.ptyIn(paneKey, context)
  readonly getLivePtyIdForPaneKey: Records['getLivePtyIdForPaneKey'] = (paneKey, context) =>
    this.panes.livePtyIdIn(paneKey, context)
  readonly hasLiveTerminalForPaneKey: Records['hasLiveTerminalForPaneKey'] = (paneKey, context) =>
    this.panes.livePtyIdIn(paneKey, context) !== null
  readonly getTerminalHandleForPaneKey: Records['getTerminalHandleForPaneKey'] = (...args) =>
    this.panes.handleIn(...args)
  readonly getTerminalWorktreeIdForPaneKey: Records['getTerminalWorktreeIdForPaneKey'] = (
    paneKey
  ) => this.panes.worktreeIdOf(paneKey)
  ptyOfStatusPane(paneKey: string) {
    return this.panes.ptyOfStatus(paneKey)
  }
  readonly resolveRemotePaneTerminalHandle: Records['resolveRemotePaneTerminalHandle'] = (ptyId) =>
    this.panes.remoteHandleOf(ptyId, (handle) => this.resolveLiveLeafForHandle(handle)?.ptyId)
  readonly collectAgentStatusPaneKeysForPty: Records['collectAgentStatusPaneKeysForPty'] = (
    ptyId
  ) => this.ptyPaneKeys.collectForAgentStatus(ptyId)

  readonly followExportedPaneKeys: Records['followExportedPaneKeys'] = () =>
    this.panes.followExportedKeys()
  readonly getPtyManualTitle: Records['getPtyManualTitle'] = (pty) => this.panes.manualTitleOf(pty)
  readonly createTerminalIdentityRawInputs: Records['createTerminalIdentityRawInputs'] = () =>
    this.identityReads.rawInputs()
  readonly createTerminalIdentityReadContext: Records['createTerminalIdentityReadContext'] = (
    inputs
  ) => this.identityReads.open(inputs)

  // Handles issued to a terminal.
  readonly issueHandle: Records['issueHandle'] = (leaf, context) =>
    this.terminalHandles.issueLeaf(leaf, context)
  readonly issuePtyHandle: Records['issuePtyHandle'] = (pty, context) =>
    this.terminalHandles.issuePty(pty, context)
  readonly getExistingTerminalHandlesForPtyId: Records['getExistingTerminalHandlesForPtyId'] = (
    ptyId
  ) => this.terminalHandles.existingForPty(ptyId)
  preAllocateHandleForPty(ptyId: string): string {
    return this.terminalHandles.preAllocate(ptyId)
  }
  readonly createPreAllocatedTerminalHandle: Records['createPreAllocatedTerminalHandle'] = () =>
    this.terminalHandles.create()
  readonly registerPreAllocatedHandleForPty: Records['registerPreAllocatedHandleForPty'] = (
    ...args
  ) => this.providerTerminalHandles.register(...args)
  continueSavedPaneLineCursors(ptyId: string, tabId: string, leafId: string): number {
    return this.terminalLineCursors.continueSavedPane(ptyId, tabId, leafId)
  }

  /** Every handle a terminal answers to, given one if it has none; throws when the terminal is unknown. */
  getTerminalHandlesForPtyId(ptyId: string): string[] {
    return everyHandleOf(ptyId, this, this.deps.registry())
  }

  ptyRecordOf(ptyId: string) {
    return this.ptysById.get(ptyId)
  }

  readonly ptysVisibleTo: Records['ptysVisibleTo'] = (viewer) =>
    ptysVisibleTo(viewer, this.ptysById)

  isOwnerPtyId(ptyId: string): boolean {
    return isOwnerPty(ptyId, this.ptysById.get(ptyId))
  }

  isTeammatePtyId(ptyId: string): boolean {
    return isTeammatePty(ptyId, this.ptysById.get(ptyId))
  }

  readonly tabWorkspaceOf: Records['tabWorkspaceOf'] = (of) =>
    typeof of === 'string' ? of : of.worktreeId

  /** A finished command keeps its handle when its pane starts again; the next process gets its own. */
  private releaseFinishedHandle(paneKey: string): void {
    const pane = parsePaneKey(paneKey)
    if (!pane || this.paneStarts.startStatuses.peek(paneKey)?.status !== 'starting') {
      return
    }
    const leafKey = runtimeLeafKey(pane.tabId, pane.leafId)
    const leaf = this.leaves.get(leafKey)
    const handle = this.handleByLeafKey.get(leafKey)
    if (
      leaf?.ptyId === null &&
      handle &&
      this.handles.get(handle)?.ptyId &&
      !this.sleptLeafHandles.isSleptBinding(handle, leaf)
    ) {
      this.terminalHandleRetirement.retireLeaf(leafKey)
    }
  }

  getLeavesForPty(ptyId: string): readonly RuntimeLeafRecord[] {
    return this.leavesByPtyId.get(ptyId) ?? []
  }

  getPrimaryLeafForPty(ptyId: string): RuntimeLeafRecord | null {
    return this.getLeavesForPty(ptyId)[0] ?? null
  }

  leafExistsForPty(ptyId: string): boolean {
    return this.getLeavesForPty(ptyId).length > 0
  }

  rebuildLeafPtyIndex(): void {
    this.leavesByPtyId = indexLeavesByPty(this.leaves.values())
  }

  replaceLeafIndex(next: Map<string, readonly RuntimeLeafRecord[]>): void {
    this.leavesByPtyId = next
  }

  clearLeafIndex(): void {
    this.leavesByPtyId.clear()
  }

  rememberDetachedPreAllocatedLeaves(): void {
    for (const leaf of this.leaves.values()) {
      if (leaf.ptyId && this.handleByPtyId.has(leaf.ptyId)) {
        // Agent identity via ORCA_TERMINAL_HANDLE must survive renderer graph loss while the PTY lives.
        this.detachedPreAllocatedLeaves.set(leaf.ptyId, leaf)
      }
    }
  }

  setPtyConnected(pty: RuntimePtyWorktreeRecord, connected: boolean): void {
    const prior = mainPaneRecordFacts(pty)
    this.terminalIdentity.setPtyConnected(pty, connected)
    pty.disconnectedAt = connected ? null : (pty.disconnectedAt ?? Date.now())
    if (!prior?.connected && connected) {
      this.deps.registry().onPtyConnectedLive(pty.ptyId)
    }
    this.deps.mainSurfaces.terminalRecordChanged(prior, pty)
  }

  getTerminalTopologyRevision(worktreeId: string): number {
    const repoId = getRepoIdFromWorktreeId(worktreeId)
    const session = this.deps.sessions().getWorkspaceSessionForWorktree(worktreeId)
    return (
      session?.terminalTopologyRevisionByRepoId?.[repoId] ??
      this.topologyRevisionByRepo.get(repoId) ??
      0
    )
  }

  lastCommandFinishSequence(ptyId: string): number {
    return this.deps.output().titleTrackers.get(ptyId)?.lastCommandFinishSequence ?? 0
  }

  nextTitleObservationSequence(): number {
    this.titleObservationSequence += 1
    return this.titleObservationSequence
  }

  noteTerminalSpawnCommand(ptyId: string, command: string | null | undefined): void {
    const trimmed = typeof command === 'string' ? command.trim() : ''
    if (trimmed.length > 0) {
      this.terminalSpawnCommandsByPtyId.set(ptyId, trimmed)
    }
  }

  spawnCommandOf(ptyId: string): string | undefined {
    return this.terminalSpawnCommandsByPtyId.get(ptyId)
  }

  forgetSpawnCommand(ptyId: string): void {
    this.terminalSpawnCommandsByPtyId.delete(ptyId)
  }

  noteTerminalSpawnCommit(commit: TerminalSpawnCommit, expectedSourceBinding?: unknown): void {
    this.terminalRunFacts.recordSpawnCommit(commit, expectedSourceBinding)
    this.intentionalPtyStops.noteSpawnCommit(commit.id)
  }

  /** Main saw this process start, so no later reattach of it this run hides a command start. */
  readonly vouchSpawnedTerminal = (ptyId: string): void =>
    vouchTerminalSpawn(this.deps.registry().ensurePtyRecord(ptyId))

  startReattachedOutputClock(
    ptyId: string,
    attached?: { pid?: number | null; incarnationId?: string }
  ): void {
    startReattachedOutputClock(this.deps.registry().ensurePtyRecord(ptyId), attached)
  }

  /** What a terminal's own spawn reported of its host's terminals; asks no host. */
  getSpawnHostTerminalUsage(handle: string) {
    return this.ptysById.get(this.handles.get(handle)?.ptyId ?? '')?.spawnHostTerminalUsage
  }
}
