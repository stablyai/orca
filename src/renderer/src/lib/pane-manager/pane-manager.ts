import type {
  PaneManagerOptions,
  PaneStyleOptions,
  ManagedPane,
  ManagedPaneInternal,
  PaneRenderingDiagnostics,
  DropZone,
  PaneActivationOptions
} from './pane-manager-types'
import type { SplitPaneAroundLeafIdsOptions } from './pane-layout/pane-subtree-split'
import type { PaneManagerHost } from './pane-manager-host'
import { disposeDividersIn } from './pane-layout/pane-divider'
import {
  cancelActivePaneDrag,
  createDragReorderState,
  handlePaneDrop
} from './pane-layout/pane-drag-reorder'
import { beginPaneDragFromPointerDown } from './pane-layout/pane-drag-pointer'
import { setLigaturesEnabled, disposePane } from './pane-lifecycle'
import { setInlineImagesEnabled } from './terminal-rendering/pane-inline-images'
import { clearPendingReparentBatch, fitAllPanesInternal } from './pane-layout/pane-tree-ops'
import { collectPublicPanes, toPublicPane } from './pane-public-view'
import { applyTerminalGpuAcceleration } from './terminal-rendering/pane-terminal-gpu-acceleration'
import { detachPanesWebglForRebuild } from './terminal-rendering/pane-webgl-reattach'
import {
  markPaneComplexScriptOutput,
  clearPaneWebglTextureAtlases,
  presentPaneViewports,
  resetPaneWebglTextureAtlases,
  resumePaneManagerRendering,
  setPaneGpuRenderingState,
  suspendPaneManagerRendering
} from './terminal-rendering/pane-rendering-control'
import type { TerminalLeafId } from '../../../../shared/workspace-layout/stable-pane-id'
import {
  notePaneManagerVisibility,
  registerLivePaneManager,
  unregisterLivePaneManager
} from './pane-manager-registry'
import { releaseHiddenWebglRetention } from './terminal-rendering/terminal-webgl-hidden-retention'
import {
  schedulePaneRevealPresent,
  schedulePaneRevealRepaint
} from './terminal-rendering/pane-reveal-repaint'
import { PaneIdentityRegistry } from './pane-identity-registry'
import { PaneReparentFrameTracker } from './pane-layout/pane-reparent-frame-tracker'
import {
  closePaneOnManager,
  detachPaneForExternalMoveOnManager,
  retirePanePreservingPtyOnManager,
  splitPaneAroundLeafIdsOnManager,
  splitPaneOnManager
} from './pane-manager-tree-mutations'
import {
  activateManagedPane,
  applyManagedPaneStyles,
  createInitialManagedPane,
  createManagedPaneInternal,
  publishManagedPaneCreated
} from './pane-manager-pane-creation'
import { createManagedPaneDivider, createPaneDragCallbacks } from './pane-manager-drag-wiring'
import {
  equalizeManagedPaneSizes,
  fitRevealedPanes,
  refreshAllPaneTerminals
} from './pane-manager-layout-sweeps'
import { collectPaneRenderingDiagnostics } from './terminal-rendering/pane-rendering-diagnostics'
import { snapshotManualRenderDesync } from '@/components/terminal-pane/render-health/terminal-render-desync-snapshot'
import { applyPaneLayoutGeometry } from './pane-layout/pane-layout-geometry-apply'
import type { TerminalPaneLayoutNode } from '../../../../shared/workspace-layout/terminal-tab-types'
import { FIRST_PANE_ID } from '../../../../shared/workspace-layout/pane-key'

export class PaneManager {
  private root: HTMLElement
  private panes = new Map<number, ManagedPaneInternal>()
  private activePaneId: number | null = null
  private nextPaneId = FIRST_PANE_ID
  private options: PaneManagerOptions
  private styleOptions: PaneStyleOptions = {}
  private destroyed = false
  private renderingSuspended: boolean
  private atlasRecoveryVisible: boolean
  private identities = new PaneIdentityRegistry()
  private reparentFrames = new PaneReparentFrameTracker(() => this.destroyed)

  private dragState = createDragReorderState()

  private host: PaneManagerHost

  constructor(root: HTMLElement, options: PaneManagerOptions) {
    this.root = root
    this.options = options
    this.renderingSuspended = options.initialRenderingSuspended === true
    this.atlasRecoveryVisible = !this.renderingSuspended
    this.host = {
      panes: this.panes,
      root: this.root,
      identities: this.identities,
      dragState: this.dragState,
      options: this.options,
      getActivePaneId: () => this.activePaneId,
      getStyleOptions: () => this.styleOptions,
      isDestroyed: () => this.destroyed,
      isRenderingSuspended: () => this.renderingSuspended,
      allocatePaneId: () => this.nextPaneId++,
      createPaneInternal: (leafIdHint) => createManagedPaneInternal(this.host, leafIdHint),
      createDivider: (isVertical) => createManagedPaneDivider(this.host, isVertical),
      publishPaneCreated: (pane, spawnHints) =>
        publishManagedPaneCreated(this.host, pane, spawnHints),
      getDragCallbacks: () => createPaneDragCallbacks(this.host),
      setActivePane: (paneId, opts) => this.setActivePane(paneId, opts),
      setActivePaneId: (paneId) => {
        this.activePaneId = paneId
      },
      requestPaneReparentFrame: (callback) => this.reparentFrames.request(callback)
    }
    // Atlas recovery must reach every manager (resetAndRefreshAllTerminalWebglAtlases explains shared generations).
    registerLivePaneManager(this, () => detachPanesWebglForRebuild(this.panes.values()))
  }

  createInitialPane(opts?: { focus?: boolean; leafId?: string }): ManagedPane {
    return createInitialManagedPane(this.host, opts)
  }

  splitPane(
    paneId: number,
    direction: 'vertical' | 'horizontal',
    opts?: Parameters<typeof splitPaneOnManager>[3]
  ): ManagedPane | null {
    return splitPaneOnManager(this.host, paneId, direction, opts)
  }

  splitPaneAroundLeafIds(
    sourceLeafIds: readonly string[],
    fallbackPaneId: number,
    direction: 'vertical' | 'horizontal',
    opts?: SplitPaneAroundLeafIdsOptions
  ): ManagedPane | null {
    return splitPaneAroundLeafIdsOnManager(
      this.host,
      sourceLeafIds,
      fallbackPaneId,
      direction,
      opts
    )
  }

  closePane(paneId: number): void {
    closePaneOnManager(this.host, paneId)
  }

  detachPaneForExternalMove(paneId: number): boolean {
    return detachPaneForExternalMoveOnManager(this.host, paneId)
  }

  retirePanePreservingPty(paneId: number): boolean {
    return retirePanePreservingPtyOnManager(this.host, paneId)
  }

  getPanes(limit = Number.POSITIVE_INFINITY): ManagedPane[] {
    return collectPublicPanes(this.panes, limit)
  }

  /** Count without allocating public pane wrappers on the crash path. */
  getPaneCount(): number {
    return this.panes.size
  }

  fitAllPanes(): void {
    fitAllPanesInternal(this.panes)
  }

  fitAllRevealedPanes(): void {
    fitRevealedPanes(this.panes)
  }

  refreshAllPanes(): void {
    refreshAllPaneTerminals(this.panes)
  }

  equalizePaneSizes(): void {
    equalizeManagedPaneSizes(this.panes, this.root, this.options.onLayoutChanged)
  }

  /** Apply host split orientation/ratios; followFrameTree also reshapes matching leaves. Never emit onLayoutChanged: host geometry must not persist or push back. */
  applyLayoutGeometry(layout: TerminalPaneLayoutNode, followFrameTree = false): boolean {
    return applyPaneLayoutGeometry(this.host, layout, followFrameTree)
  }

  getActivePane(): ManagedPane | null {
    const pane = this.activePaneId === null ? undefined : this.panes.get(this.activePaneId)
    return pane ? toPublicPane(pane) : null
  }

  getRenderingDiagnostics(): PaneRenderingDiagnostics[] {
    return collectPaneRenderingDiagnostics(this.panes)
  }

  // Keep synchronous frame capture with the terminal chunk, off the idle renderer's import graph.
  readonly snapshotManualRenderDesync = snapshotManualRenderDesync

  hasWebglRenderer(paneId: number): boolean {
    return this.panes.get(paneId)?.webglAddon != null
  }

  getLeafId(numericPaneId: number): TerminalLeafId | null {
    return this.identities.getLeafId(numericPaneId)
  }

  getNumericIdForLeaf(leafId: string): number | null {
    return this.identities.getNumericIdForLeaf(leafId)
  }

  getLeafIdMap(): Map<number, TerminalLeafId> {
    return this.identities.getLeafIdMap()
  }

  adoptLeafId(numericPaneId: number, leafId: string): boolean {
    const pane = this.panes.get(numericPaneId)
    if (!pane) {
      return false
    }
    return this.identities.adoptPaneLeafId(numericPaneId, pane, leafId)
  }

  setActivePane(paneId: number, opts?: PaneActivationOptions): void {
    const pane = this.panes.get(paneId)
    if (!pane) {
      return
    }
    activateManagedPane(this.host, pane, opts)
  }

  setPaneStyleOptions(opts: PaneStyleOptions): void {
    this.styleOptions = { ...opts }
    applyManagedPaneStyles(this.host)
  }

  private withPane<T>(paneId: number, apply: (pane: ManagedPaneInternal) => T): T | undefined {
    const pane = this.panes.get(paneId)
    return pane ? apply(pane) : undefined
  }

  setPaneLigaturesEnabled(paneId: number, enabled: boolean): void {
    this.withPane(paneId, (pane) => setLigaturesEnabled(pane, enabled))
  }

  setPaneInlineImagesEnabled(paneId: number, enabled: boolean): void {
    this.withPane(paneId, (pane) => setInlineImagesEnabled(pane, enabled))
  }

  setPaneGpuRendering(paneId: number, enabled: boolean): void {
    setPaneGpuRenderingState(this.panes, paneId, enabled)
  }

  setTerminalGpuAcceleration(mode: PaneManagerOptions['terminalGpuAcceleration']): void {
    applyTerminalGpuAcceleration(this.panes.values(), this.options, mode)
  }

  markPaneHasComplexScriptOutput(paneId: number): void {
    markPaneComplexScriptOutput(this.panes, paneId)
  }

  resetWebglTextureAtlases(): void {
    resetPaneWebglTextureAtlases(this.panes.values())
  }

  clearWebglTextureAtlases(): void {
    clearPaneWebglTextureAtlases(this.panes.values())
  }

  presentViewports(synchronous = false): void {
    presentPaneViewports(this.panes.values(), synchronous)
  }

  forEachInternalPane(visit: (pane: ManagedPaneInternal) => boolean | void): boolean {
    for (const pane of this.panes.values()) {
      if (visit(pane) === true) {
        return true
      }
    }
    return false
  }

  setAtlasRecoveryVisible(visible: boolean): void {
    this.atlasRecoveryVisible = visible
    notePaneManagerVisibility(this)
  }

  containsElement(element: Element): boolean {
    return this.root.contains(element)
  }

  isVisibleForAtlasRecovery(): boolean {
    return this.atlasRecoveryVisible && !this.destroyed
  }

  scheduleRevealRepaint(): void {
    // Settled-frame callbacks can outlive hide/destroy; repainting then revives contexts and latches backoff that downgrades unrelated panes.
    schedulePaneRevealRepaint(this, this.panes)
  }

  scheduleRevealPresent(): void {
    // Ordinary reveal retains the canvas through DEC 2026; skip delayed presentation if hidden again.
    schedulePaneRevealPresent(this, this.panes)
  }

  suspendRendering(options?: Parameters<typeof suspendPaneManagerRendering>[3]): boolean {
    this.renderingSuspended = true
    const live = () => (this.destroyed ? [] : this.panes.values())
    const resolvedOptions =
      typeof options === 'string'
        ? { mode: options, preferredPaneId: this.activePaneId }
        : { ...options, preferredPaneId: options?.preferredPaneId ?? this.activePaneId }
    return suspendPaneManagerRendering(this, live, this.options.retainHiddenWebgl, resolvedOptions)
  }

  resumeRendering(mode: 'full' | 'light' = 'full'): void {
    this.renderingSuspended = false
    resumePaneManagerRendering(this.panes.values(), this, mode)
  }

  movePane(sourcePaneId: number, targetPaneId: number, zone: DropZone): void {
    handlePaneDrop(sourcePaneId, targetPaneId, zone, this.dragState, this.host.getDragCallbacks())
  }

  beginPaneDragFromPointerDown(paneId: number, handle: HTMLElement, event: PointerEvent): void {
    beginPaneDragFromPointerDown(
      handle,
      paneId,
      this.dragState,
      this.host.getDragCallbacks(),
      event
    )
  }

  destroy(): void {
    this.destroyed = true
    unregisterLivePaneManager(this)
    releaseHiddenWebglRetention(this)
    cancelActivePaneDrag(this.dragState)
    this.reparentFrames.cancelPending()
    clearPendingReparentBatch(this.root)
    for (const pane of this.panes.values()) {
      disposePane(pane, this.panes)
    }
    this.identities.clear()
    disposeDividersIn(this.root)
    this.root.innerHTML = ''
    this.activePaneId = null
  }
}
