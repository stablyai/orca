import type { OrcaRuntimeWithTransitionGraphReloadToTerminalState as TransitionGraphReloadToTerminalStateMethods } from './session-graph-authority'
import type { OrcaRuntimeWithBindPtyIncarnationHandle as BindPtyIncarnationHandleMethods } from '../terminal/identity/terminal-handle-bindings'
import { OrcaRuntimeWithSessionTitleAuthority } from '../session-tabs/publication/session-title-publisher'
import type { RuntimeRendererReloadFence } from './renderer-reload-fence'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../shared/workspace-layout/layout-owner-switch'
import { HEADLESS_RUNTIME_WINDOW_ID } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { AttachedWindowPublisher } from './attached-window-publishers'
import { startedMainTerminalSurfaces } from '../terminal/surface/main-terminal-surfaces'
import { rendererStatusReplica } from './renderer-status-replica'

export abstract class OrcaRuntimeWithHasTerminalsForWorktree extends OrcaRuntimeWithSessionTitleAuthority {
  /** Phone frames held for an unseeded renderer's snapshot are owed once it loses authority. */
  protected releaseUnseededPhoneFrames(): void {
    for (const worktreeId of rendererStatusReplica(this).unseededWorktrees()) {
      this.scheduleMobileSessionTabsChanged(worktreeId)
    }
  }

  protected abstract assertStableReadyGraph(
    ...args: Parameters<TransitionGraphReloadToTerminalStateMethods['assertStableReadyGraph']>
  ): ReturnType<TransitionGraphReloadToTerminalStateMethods['assertStableReadyGraph']>

  protected abstract captureReadyGraphEpoch(
    ...args: Parameters<TransitionGraphReloadToTerminalStateMethods['captureReadyGraphEpoch']>
  ): ReturnType<TransitionGraphReloadToTerminalStateMethods['captureReadyGraphEpoch']>

  protected abstract clearPtyIncarnationHandles(
    ...args: Parameters<BindPtyIncarnationHandleMethods['clearPtyIncarnationHandles']>
  ): ReturnType<BindPtyIncarnationHandleMethods['clearPtyIncarnationHandles']>

  protected abstract invalidatePtyIncarnationHandle(
    ...args: Parameters<BindPtyIncarnationHandleMethods['invalidatePtyIncarnationHandle']>
  ): ReturnType<BindPtyIncarnationHandleMethods['invalidatePtyIncarnationHandle']>

  protected abstract refreshWritableFlags(
    ...args: Parameters<BindPtyIncarnationHandleMethods['refreshWritableFlags']>
  ): ReturnType<BindPtyIncarnationHandleMethods['refreshWritableFlags']>

  protected abstract rememberDetachedPreAllocatedLeaves(
    ...args: Parameters<BindPtyIncarnationHandleMethods['rememberDetachedPreAllocatedLeaves']>
  ): ReturnType<BindPtyIncarnationHandleMethods['rememberDetachedPreAllocatedLeaves']>

  protected abstract restoreHeadlessGraphAuthority(
    ...args: Parameters<
      TransitionGraphReloadToTerminalStateMethods['restoreHeadlessGraphAuthority']
    >
  ): ReturnType<TransitionGraphReloadToTerminalStateMethods['restoreHeadlessGraphAuthority']>

  protected abstract shouldRestoreHeadlessGraph(
    ...args: Parameters<TransitionGraphReloadToTerminalStateMethods['shouldRestoreHeadlessGraph']>
  ): ReturnType<TransitionGraphReloadToTerminalStateMethods['shouldRestoreHeadlessGraph']>

  protected abstract transitionGraphReloadToTerminalState(
    ...args: Parameters<
      TransitionGraphReloadToTerminalStateMethods['transitionGraphReloadToTerminalState']
    >
  ): ReturnType<TransitionGraphReloadToTerminalStateMethods['transitionGraphReloadToTerminalState']>

  async hasTerminalsForWorktree(worktreeSelector: string): Promise<boolean> {
    const graphEpoch = this.captureReadyGraphEpoch()
    const worktree = await this.resolveWorkspaceSelector(worktreeSelector)
    this.assertStableReadyGraph(graphEpoch)
    for (const leaf of this.leaves.values()) {
      if (leaf.worktreeId === worktree.id && leaf.ptyId) {
        return true
      }
    }
    for (const pty of this.ptysById.values()) {
      if (pty.worktreeId === worktree.id && pty.connected) {
        return true
      }
    }
    return false
  }

  private dropSecondaryOrPromote(windowId: number, remaining: AttachedWindowPublisher): void {
    const affectedViews = this.windowPublishers.dropWindowFacts(windowId)
    const surfaces = ORCA_LAYOUT_OWNER_IS_MAIN ? startedMainTerminalSurfaces(this) : null
    surfaces?.dropWindow(windowId)
    if (windowId === this.authoritativeWindowId) {
      this.authoritativeWindowId = remaining.windowId
      this.rendererGeneration = remaining.rendererGeneration
      if (remaining.status === 'ready') {
        this.graphReloadLifecycle.settleActive('cancelled')
        this.graphStatus = 'ready'
        this.setTerminalSideEffectConsumerAvailable(true)
        this.refreshWritableFlags()
      } else {
        this.graphStatus = remaining.status
      }
      if (typeof this.rendererGeneration === 'string') {
        rendererStatusReplica(this).beginEpoch(this.rendererGeneration)
      }
      this.windowPublishers.refreshSurfacesAfterDrop(surfaces)
      return
    }
    this.windowPublishers.refreshSurfacesAfterDrop(surfaces, affectedViews)
  }

  markRendererReloading(windowId: number): RuntimeRendererReloadFence | null {
    if (
      windowId !== HEADLESS_RUNTIME_WINDOW_ID &&
      this.authoritativeWindowId === HEADLESS_RUNTIME_WINDOW_ID &&
      this.headlessGraphFallbackAvailable
    ) {
      this.attachWindow(windowId)
      const revision = this.graphReloadLifecycle.getActiveRevision()
      return this.authoritativeWindowId === windowId && revision !== null
        ? { revision, recovery: 'headless' }
        : null
    }
    const publisher = this.windowPublishers.get(windowId)
    if (!publisher && windowId !== this.authoritativeWindowId) {
      return null
    }
    if (publisher && this.windowPublishers.hasOtherReadyDesktop(windowId)) {
      return this.windowPublishers.beginSecondaryReload(publisher)
    }
    if (windowId !== this.authoritativeWindowId) {
      return null
    }
    if (this.graphStatus === 'reloading') {
      const revision = this.graphReloadLifecycle.begin(windowId)
      this.windowPublishers.markReloading(windowId, revision)
      return {
        revision,
        recovery: this.shouldRestoreHeadlessGraph(windowId) ? 'headless' : 'reloading'
      }
    }
    if (this.graphStatus !== 'ready') {
      return null
    }
    return { revision: this.beginGraphReload(windowId), recovery: 'renderer' }
  }

  protected beginGraphReload(windowId: number): number {
    const titleAuthority = this.captureSessionTitleAuthority()
    // Compare incarnations against the rebuilt graph before staling proven process identities.
    this.terminalIdentity.advanceRendererEpoch()
    this.graphStatus = 'reloading'
    const revision = this.graphReloadLifecycle.begin(windowId)
    this.windowPublishers.markReloading(windowId, revision)
    this.setTerminalSideEffectConsumerAvailable(false)
    this.rememberDetachedPreAllocatedLeaves()
    // A null incarnation is safe within one graph diff, but cannot prove a same-id PTY survived a renderer reload.
    for (const [ptyId, retained] of this.handleByPtyIncarnation) {
      if (retained.incarnationId === null) {
        this.invalidatePtyIncarnationHandle(ptyId)
      }
    }
    this.terminalIdentity.clearHandles()
    this.terminalIdentity.clearLeafBindings()
    // Preserve CLI handles and incarnation waiters across reload; graph adoption may rejoin the same PTY.
    this.refreshWritableFlags()
    this.republishSessionTitleAuthorityChanges(titleAuthority)
    return revision
  }

  markRendererReloadCancelled(windowId: number, fence: RuntimeRendererReloadFence): boolean {
    const publisher = this.windowPublishers.get(windowId)
    if (publisher && publisher.status === 'reloading' && this.graphStatus === 'ready') {
      return this.windowPublishers.cancelSecondaryReload(publisher, fence)
    }
    if (
      windowId !== this.authoritativeWindowId ||
      this.graphStatus !== 'reloading' ||
      !this.graphReloadLifecycle.settle(fence.revision, 'cancelled')
    ) {
      return false
    }
    if (fence.recovery === 'headless' && this.shouldRestoreHeadlessGraph(windowId)) {
      this.restoreHeadlessGraphAuthority()
      return false
    }
    if (fence.recovery === 'renderer') {
      const titleAuthority = this.captureSessionTitleAuthority()
      const restoresPublishedInventory =
        this.sessionTabsInventoryPublicationEpoch === this.rendererGraphEpoch - 1
      this.graphStatus = 'ready'
      this.windowPublishers.markReady(windowId)
      this.setTerminalSideEffectConsumerAvailable(true)
      for (const leaf of this.leaves.values()) {
        this.adoptPreAllocatedHandle(leaf)
      }
      this.reconcilePtyIncarnationHandles()
      this.refreshWritableFlags()
      if (restoresPublishedInventory) {
        this.markSessionTabsInventoryPublished()
      }
      this.republishSessionTitleAuthorityChanges(titleAuthority)
      return true
    }
    this.graphReloadLifecycle.begin(windowId)
    return false
  }

  markGraphReady(windowId: number): void {
    const publisher = this.windowPublishers.markReady(windowId)
    if (windowId !== this.authoritativeWindowId) {
      if (publisher && this.graphStatus !== 'ready') {
        this.graphStatus = 'ready'
        this.setTerminalSideEffectConsumerAvailable(true)
        this.refreshWritableFlags()
      }
      return
    }
    this.graphReloadLifecycle.settleActive('success')
    if (windowId !== HEADLESS_RUNTIME_WINDOW_ID) {
      this.headlessGraphFallbackAvailable = false
      this.pendingHeadlessPromotionWindowId = null
    }
    this.graphStatus = 'ready'
    this.setTerminalSideEffectConsumerAvailable(windowId !== HEADLESS_RUNTIME_WINDOW_ID)
    this.refreshWritableFlags()
  }

  markGraphReloadFailed(
    windowId: number,
    _reason: 'renderer-frame-unavailable' | 'renderer-process-gone'
  ): void {
    const publisher = this.windowPublishers.get(windowId)
    if (!publisher && windowId !== this.authoritativeWindowId) {
      return
    }
    if (this.windowPublishers.hasOtherReadyDesktop(windowId)) {
      this.windowPublishers.markFailed(windowId)
      const ready = this.windowPublishers.pickRemainingDesktop(windowId)
      if (ready) {
        this.dropSecondaryOrPromote(windowId, ready)
      }
      return
    }
    if (windowId !== this.authoritativeWindowId) {
      return
    }
    if (this.graphStatus === 'ready') {
      this.beginGraphReload(windowId)
    }
    this.windowPublishers.markFailed(windowId)
    this.graphReloadLifecycle.settleActive('failure')
    this.transitionGraphReloadToTerminalState(windowId)
  }

  markGraphUnavailable(windowId: number): void {
    const titleAuthority = this.captureSessionTitleAuthority()
    if (
      this.authoritativeWindowId === HEADLESS_RUNTIME_WINDOW_ID &&
      windowId === this.pendingHeadlessPromotionWindowId
    ) {
      this.pendingHeadlessPromotionWindowId = null
      return
    }
    const hadPublisher = this.windowPublishers.entries.delete(windowId)
    if (!hadPublisher && windowId !== this.authoritativeWindowId) {
      return
    }
    const remaining = this.windowPublishers.pickRemainingDesktop()
    if (remaining) {
      this.dropSecondaryOrPromote(windowId, remaining)
      this.republishSessionTitleAuthorityChanges(titleAuthority)
      return
    }
    this.windowPublishers.dropWindowFacts(windowId)
    startedMainTerminalSurfaces(this)?.dropWindow(windowId)
    if (windowId !== this.authoritativeWindowId) {
      return
    }
    this.graphReloadLifecycle.settleActive('cancelled')
    // Closed windows never republish; serve/main-owned layouts must reclaim the graph (#27292).
    if (ORCA_LAYOUT_OWNER_IS_MAIN || this.servesHeadlessGraph) {
      this.headlessGraphFallbackAvailable = true
    }
    if (this.shouldRestoreHeadlessGraph(windowId)) {
      this.pendingHeadlessPromotionWindowId = null
      this.restoreHeadlessGraphAuthority()
      this.republishSessionTitleAuthorityChanges(titleAuthority, this.republishBrowserSessionTabs())
      return
    }
    // Without an authoritative graph, live-terminal operations must fail closed.
    if (this.graphStatus !== 'unavailable') {
      this.terminalIdentity.advanceRendererEpoch()
    }
    this.graphStatus = 'unavailable'
    this.setTerminalSideEffectConsumerAvailable(false)
    this.authoritativeWindowId = null
    this.rememberDetachedPreAllocatedLeaves()
    for (const [ptyId, handle] of this.handleByPtyId) {
      if (this.handleByPtyIncarnation.get(ptyId)?.handle === handle) {
        this.terminalIdentity.unbindPty(ptyId)
      }
    }
    this.terminalIdentity.clearTabs()
    this.terminalIdentity.clearLeaves()
    this.leavesByPtyId.clear()
    this.terminalIdentity.clearHandles()
    this.terminalIdentity.clearLeafBindings()
    this.clearPtyIncarnationHandles()
    // Keep pre-allocated CLI handles for reconnect adoption.
    this.terminalWaiters.rejectRendererBound('terminal_handle_stale')
    this.onSleptLeafGraphSynced()
    this.releaseUnseededPhoneFrames()
    this.republishSessionTitleAuthorityChanges(titleAuthority, this.republishBrowserSessionTabs())
    this.releaseAgentSenderHistoryIfUnobserved()
  }

  // Renderer browser rows are listed only while their window exists; a version bump lets every client apply the drop.
  private republishBrowserSessionTabs(): Set<string> {
    const republished = new Set<string>()
    for (const [worktreeId, snapshot] of this.mobileSessionTabsByWorktree) {
      if (snapshot.tabs.some((tab) => tab.type === 'browser')) {
        this.republishMobileSessionTabsSnapshot(worktreeId)
        republished.add(worktreeId)
      }
    }
    return republished
  }

  protected handleGraphReloadTimeout(windowId: number): void {
    if (windowId !== this.authoritativeWindowId || this.graphStatus !== 'reloading') {
      return
    }
    this.transitionGraphReloadToTerminalState(windowId)
  }
}
