import type {
  RuntimePtyWorktreeRecord,
  PtyRegistrationClaim
} from '../records/runtime-terminal-state-records'
import type { PtyIncarnationId } from '#shared/terminal/pty/lifecycle/pty-incarnation'
import { SleptLeafHandles } from '../../session-graph/slept-leaf-handles'
import type { SleptMailRecord } from '../../orchestration/mailbox/routing/mail-wake-obligation'
import { RuntimeHeadlessTabProperties } from '../../session-tabs/layout/headless-tab-properties'
import { DaemonLaunchNotes } from './daemon-launch-note'
import type { LaunchedAgentForeground } from '../wait/launched-agent-foreground'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { isValidTerminalTabId } from '#shared/workspace-layout/terminal-surfaces/terminal-tab-id'
import { isTerminalLeafId, makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { spawnSurfaceClaimSequence } from '../surface/pty-recorded-surface-topology'
import { orchestrationHostScopeOf } from '../../orchestration/terminal-authority/verify-orchestration-compatibility-caller'
import type { RuntimeMobileSessionCreateTerminalResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { mainTerminalRegistered } from '../surface/main-terminal-surfaces'
import { assertPaneBoundAtRegistration, isRuntimeHostedWorkspace } from './bind-first-registration'
import { bindAgyTerminalAuthority } from '../../../antigravity/agy-terminal-authority'
import type { PtyRegistrationClaims } from './pty-registration-claims'
import type { PtyRegistrationBinding } from './registered-launches'
import { RegisteredLaunches } from './registered-launches'
import { PtyExecutionContexts } from '../launch/pty-execution-contexts'

/** Binds a spawned or reattached process to its pane, workspace, handles and launch. */
export abstract class OrcaRuntimeWithRegisterPty extends RuntimeHeadlessTabProperties {
  protected abstract noteBotBudgetRegistrationClaim(claim: PtyRegistrationClaim): void

  protected abstract ensurePtyBackedMobileSurfaceForRendererTab(
    worktreeId: string,
    tabId: string
  ): RuntimeMobileSessionCreateTerminalResult | null

  protected abstract getOrCreatePtyWorktreeRecord(ptyId: string): RuntimePtyWorktreeRecord | null
  protected abstract sleepingMailRecord(paneKey: string): SleptMailRecord | null
  protected abstract watchLaunchComposer(ptyId: string, agent: TuiAgent | null): void

  abstract readLaunchedAgentForeground(
    ptyId: string,
    agent: TuiAgent
  ): Promise<LaunchedAgentForeground>

  protected readonly daemonLaunchNotes = new DaemonLaunchNotes({
    getPtyController: () => this.ptyController,
    getPty: (ptyId) => this.ptysById.get(ptyId),
    getLeavesForPty: (ptyId) => this.getLeavesForPty(ptyId),
    watchLaunchComposer: (ptyId, agent) => this.watchLaunchComposer(ptyId, agent),
    readLaunchedAgentForeground: (ptyId, agent) => this.readLaunchedAgentForeground(ptyId, agent),
    retireLaunchlessAgent: (paneKey) =>
      this.retireAgentHookCompatibilityAuthorityFn?.(paneKey, { launchRetired: true })
  })

  private readonly registeredLaunches = new RegisteredLaunches(
    this.terminalIdentity,
    {
      paneOf: (pty) => this.paneOfPty(pty),
      watchLaunchComposer: (ptyId, agent) => this.watchLaunchComposer(ptyId, agent)
    },
    this.daemonLaunchNotes
  )

  private readonly ptyExecutionContexts = new PtyExecutionContexts(
    this.terminalIdentity,
    this.wslDistroByPtyId,
    this.ptyRegistrationClaims,
    this.terminalCwds,
    {
      hasScreen: (ptyId) => this.headlessTerminals.has(ptyId),
      disposeScreen: (ptyId) => this.headlessRetention.dispose(ptyId),
      rebuildScreen: (ptyId) => this.headlessReplacement.replace(ptyId)
    }
  )

  protected readonly sleptLeafHandles = new SleptLeafHandles({
    identity: this.terminalIdentity,
    runtimeId: this.runtimeId,
    statusRowsOf: (paneKey) => this.getAgentStatusSnapshotForPaneFn?.(paneKey) ?? [],
    sleepRecordOf: (paneKey) => this.sleepingMailRecord(paneKey),
    savedPaneOf: (paneKey) => this.sleptAgents.savedPaneOf(paneKey),
    latestDispatchOf: (paneKey) => this._orchestrationDb?.getLatestDispatchForTerminal('', paneKey),
    adoptFirstPty: (leafKey, ptyId, generation) =>
      this.terminalHandles.adoptFirstPtyForLeaf(leafKey, ptyId, generation),
    lineCursors: this.terminalLineCursors
  })

  registerPty(
    ptyId: string,
    worktreeId: string,
    connectionId: string | null = null,
    binding?: PtyRegistrationBinding,
    isWsl?: boolean
  ): void {
    this.ptyRegistrationClaims.assertNotExited(ptyId, binding?.incarnationId)
    const existingPty = this.ptysById.get(ptyId)
    // Why: a relay reattach can finish registering after a stop recorded that incarnation's exit.
    if (
      binding?.incarnationId !== undefined &&
      existingPty?.incarnationId === binding.incarnationId &&
      !existingPty.connected &&
      this.getPtyLivenessVerdict(ptyId)?.status === 'exited'
    ) {
      return
    }
    this.invalidatePtyControllerInventoryForLifecycle(ptyId, connectionId)
    const replacementHandle = binding?.terminalHandle?.trim()
    const pendingReplacement = this.providerTerminalHandles.replacementFence(ptyId)
    const pendingReplacementMatches =
      pendingReplacement !== undefined &&
      pendingReplacement.pendingRegistration &&
      binding?.incarnationId !== undefined &&
      pendingReplacement.incarnationId === binding.incarnationId
    const incarnationChanged =
      existingPty !== undefined &&
      binding?.incarnationId !== undefined &&
      existingPty.incarnationId !== null &&
      existingPty.incarnationId !== binding.incarnationId
    if (incarnationChanged || pendingReplacementMatches) {
      // Replacement reconnects can precede handle inventory; drop predecessor aliases unless the caller proves a preallocated handle belongs to the replacement.
      const directHandle = this.handleByPtyId.get(ptyId)
      const canPreserveReplacementHandle =
        replacementHandle !== undefined &&
        replacementHandle.startsWith('term_') &&
        directHandle === replacementHandle &&
        !pendingReplacement?.staleHandles.has(replacementHandle)
      const invalidated = this.terminalHandleRetirement.retireAllOfPty(
        ptyId,
        canPreserveReplacementHandle ? replacementHandle : undefined
      )
      if (binding?.incarnationId) {
        this.providerTerminalHandles.fenceReplaced(
          ptyId,
          binding.incarnationId,
          invalidated,
          pendingReplacementMatches
        )
      }
    }
    this.ptyLiveness.forget(ptyId)
    this.mainDaemonAttachments.markSpawnPublished(ptyId)
    // Record spawn-time pane identity so stalled graph sync cannot hide the live PTY backing a pending mobile create.
    const paneKey =
      binding && isValidTerminalTabId(binding.tabId) && isTerminalLeafId(binding.leafId)
        ? makePaneKey(binding.tabId, binding.leafId)
        : null
    const pty = this.recordPtyWorktree(ptyId, worktreeId, {
      connected: true,
      connectionId,
      ...(binding && this.pendingMobileTerminalCreatesByKey.has(`${worktreeId}::${binding.tabId}`)
        ? { runtimeSessionOwned: true }
        : {}),
      ...(isWsl !== undefined ? { isWsl } : {}),
      ...(binding && paneKey
        ? {
            tabId: binding.tabId,
            paneKey,
            surfaceRecordedAtGraphSequence: spawnSurfaceClaimSequence(this.graphSequence)
          }
        : {}),
      ...(binding?.incarnationId ? { incarnationId: binding.incarnationId } : {})
    })
    if (paneKey) {
      bindAgyTerminalAuthority(paneKey, ptyId)
    }
    // Bind-first applies to main-owned layouts; paired-server workspaces and storeless test runtimes have no local binding to assert.
    if (
      paneKey &&
      this.store?.getWorkspaceSession &&
      !isRuntimeHostedWorkspace(this.tryGetWorkspaceSessionHostIdForWorktree(worktreeId))
    ) {
      assertPaneBoundAtRegistration(ptyId, paneKey, this.paneOfPty(pty).paneKey)
    }
    const hostScope = orchestrationHostScopeOf(pty)
    if (paneKey && binding?.incarnationId && hostScope) {
      this._orchestrationDb?.retainReplacedWorkerTerminalResources({
        paneKey,
        worktreeId,
        hostScope: JSON.stringify(hostScope),
        processIncarnation: `${ptyId}:${binding.incarnationId}`
      })
    }
    this.registeredLaunches.record(pty, paneKey, binding)
    this.ptyRegistrationClaims.settle(ptyId, binding?.incarnationId)
    if (pendingReplacement !== undefined) {
      const currentFence = this.providerTerminalHandles.replacementFence(ptyId)
      if (currentFence && (pendingReplacementMatches || !binding?.incarnationId)) {
        currentFence.pendingRegistration = false
      }
    }
    this.workspaceLayoutReads.invalidateRoutes?.([worktreeId])
    mainTerminalRegistered(this, ptyId, worktreeId)

    // Why: a listed surface's pending-handle → ready flip must not wait on a later renderer graph change.
    this.touchMobileSessionSnapshotsForPty(ptyId)
    // Renderer spawn proves the pending mobile tab is live; publish without waiting for its graph (#7587).
    if (binding && paneKey) {
      if (
        replacementHandle?.startsWith('term_') &&
        this.handleByPtyId.get(ptyId) !== replacementHandle
      ) {
        this.providerTerminalHandles.register(ptyId, replacementHandle)
      }
      this.ensurePtyBackedMobileSurfaceForRendererTab(worktreeId, binding.tabId)
      // A restarted pane's new process: its resumed agent may have reported before it registered.
      this.terminalWorkerRestartResume.recheckHeldPanes()
    }
  }

  assertPtyRegistrationAllowed(ptyId: string, incarnationId?: PtyIncarnationId): void {
    // Why: the controller must reject an early exit before persisting bindings or handles.
    this.ptyRegistrationClaims.assertNotExited(ptyId, incarnationId)
  }

  beginPtyRegistration(...args: Parameters<PtyRegistrationClaims['begin']>): PtyRegistrationClaim {
    const claim = this.ptyRegistrationClaims.begin(...args)
    this.noteBotBudgetRegistrationClaim(claim)
    return claim
  }

  narrowPtyRegistration(...args: Parameters<PtyRegistrationClaims['narrow']>): boolean {
    return this.ptyRegistrationClaims.narrow(...args)
  }

  cancelPendingPtyRegistration(...args: Parameters<PtyRegistrationClaims['cancel']>): void {
    this.ptyRegistrationClaims.cancel(...args)
  }

  isPtyRegistrationPending(ptyId: string): boolean {
    return this.ptyRegistrationClaims.isPending(ptyId)
  }

  onPtySpawned(
    ptyId: string,
    incarnationId?: PtyIncarnationId,
    options: { awaitsRegistration?: boolean } = {}
  ): void {
    this.invalidatePtyControllerInventoryForLifecycle(ptyId)
    const existingPty = this.ptysById.get(ptyId)
    if (
      existingPty &&
      incarnationId !== undefined &&
      existingPty.incarnationId !== null &&
      existingPty.incarnationId !== incarnationId
    ) {
      // Fence predecessors when providers announce children, before pane binding commits, so reused ids cannot route through stale handles.
      this.providerTerminalHandles.fenceReplaced(
        ptyId,
        incarnationId,
        this.terminalHandleRetirement.retireAllOfPty(ptyId),
        true
      )
      if (incarnationId) {
        this.retirePredecessorPtyExitEvidence(existingPty)
      }
    }
    this.ptyLiveness.forget(ptyId)
    this.stopRequestedPtyIds.delete(ptyId)
    if (options.awaitsRegistration !== false) {
      this.ptyRegistrationClaims.noteSpawned(ptyId, incarnationId)
    }
    this.mainDaemonAttachments.markSpawnPublished(ptyId)
    const pty = this.getOrCreatePtyWorktreeRecord(ptyId)
    if (pty) {
      if (incarnationId) {
        this.terminalIdentity.setPtyIncarnationId(pty, incarnationId)
      }
      this.terminalIdentity.setPtyConnected(pty, true)
      pty.disconnectedAt = null
    }
    for (const leaf of this.getLeavesForPty(ptyId)) {
      this.terminalIdentity.updateLeafConnected(leaf, true)
      leaf.writable = this.graphStatus === 'ready'
      this.terminalHandles.adoptPreAllocated(leaf)
    }
  }

  protected retirePredecessorPtyExitEvidence(pty: RuntimePtyWorktreeRecord): void {
    pty.lastExitCode = null
    pty.lastExitCause = null
    for (const leaf of this.getLeavesForPty(pty.ptyId)) {
      leaf.lastExitCode = null
      leaf.lastExitCause = null
    }
  }

  protected invalidatePtyControllerInventoryForLifecycle(
    ptyId: string,
    connectionId = this.ptysById.get(ptyId)?.connectionId
  ): void {
    this.ptyControllerListings.invalidateForPty(ptyId, connectionId)
  }

  preparePtyExecutionContext(...args: Parameters<PtyExecutionContexts['prepare']>): boolean {
    return this.ptyExecutionContexts.prepare(...args)
  }

  /** Arm Command Code from the spawn command; chunks arriving earlier fall back to banner detection. */
  noteTerminalSpawnCommand(ptyId: string, command: string | null | undefined): void {
    const trimmed = typeof command === 'string' ? command.trim() : ''
    if (trimmed.length > 0) {
      this.terminalSpawnCommandsByPtyId.set(ptyId, trimmed)
    }
  }

  preAllocateHandleForPty(ptyId: string): string {
    return this.terminalHandles.preAllocate(ptyId)
  }

  createPreAllocatedTerminalHandle(): string {
    return this.terminalHandles.create()
  }

  registerPreAllocatedHandleForPty(ptyId: string, handle: string): void {
    this.providerTerminalHandles.register(ptyId, handle)
  }

  continueSavedPaneLineCursors(ptyId: string, tabId: string, leafId: string): number {
    return this.terminalLineCursors.continueSavedPane(ptyId, tabId, leafId)
  }

  protected getTerminalHandlesForPtyId(ptyId: string): string[] {
    const handles = new Set(this.getExistingTerminalHandlesForPtyId(ptyId))
    for (const handle of this.getLeavesForPty(ptyId)
      .filter((candidate) => candidate.connected)
      .map((leaf) => this.issueHandle(leaf))) {
      handles.add(handle)
    }
    const pty = this.getOrCreatePtyWorktreeRecord(ptyId)
    if (!pty) {
      throw Object.assign(new Error('terminal_worktree_sleep_handle_unavailable'), { ptyId })
    }
    if (handles.size === 0) {
      handles.add(this.issuePtyHandle(pty))
    }
    return [...handles].sort()
  }
}
