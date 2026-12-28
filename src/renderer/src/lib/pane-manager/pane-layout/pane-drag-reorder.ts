import type {
  DropZone,
  ManagedPane,
  ManagedPaneInternal,
  BeginExternalPaneDrag,
  PaneDropTaker,
  PaneExternalDropTarget
} from '../pane-manager-types'
import { detachPaneFromTree, insertPaneNextTo } from './pane-tree-ops'
import {
  captureFocusedElementIn,
  isPaneReparentPending,
  restoreFocusAfterReparent
} from './pane-reparent-reattach'
import { findPaneChildren } from './pane-tree-equalization'
import { readSplitRatio } from './pane-split-ratio'
import { snapshotDomTree, type DomTreeNode } from './pane-tree-reconcile-plan'
import type { TerminalPaneLayoutNode } from '#shared/workspace-layout/terminal-tab-types'
import {
  moveLeafBeside,
  SPLIT_RATIO_TOLERANCE
} from '#shared/workspace-layout/terminal-topology/terminal-pane-tree'

export type DragReorderState = {
  dragSourcePaneId: number | null
  dropOverlay: HTMLElement | null
  currentDropTarget: { paneId: number; zone: DropZone } | null
  currentExternalDropTarget: PaneExternalDropTarget | null
  cleanupActiveDrag: ((commitDrop: boolean) => void) | null
}

export type DragReorderCallbacks = {
  getPanes: () => Map<number, ManagedPaneInternal>
  getRoot: () => HTMLElement
  isDestroyed: () => boolean
  safeFit: (pane: ManagedPane) => void
  applyActivePaneStyles: () => void
  refitPanesUnder: (el: HTMLElement) => void
  requestPaneReparentFrame?: (callback: FrameRequestCallback) => void
  onLayoutChanged?: () => void
  onDragActiveChange?: (active: boolean) => void
  beginExternalPaneDrag?: BeginExternalPaneDrag
  onDividerRatiosCommitted?: () => void
  takePaneDrop?: PaneDropTaker
  restructureWhileUnzoomed?: (restructure: () => void) => void
}

export function createDragReorderState(): DragReorderState {
  return {
    dragSourcePaneId: null,
    dropOverlay: null,
    currentDropTarget: null,
    currentExternalDropTarget: null,
    cleanupActiveDrag: null
  }
}

export function cancelActivePaneDrag(state: DragReorderState): void {
  if (state.cleanupActiveDrag) {
    state.cleanupActiveDrag(false)
    return
  }
  hideDropOverlay(state)
  state.dragSourcePaneId = null
  state.currentDropTarget = null
  state.currentExternalDropTarget = null
}

export function isPaneDropNoOp(
  sourcePaneId: number,
  targetPaneId: number,
  zone: DropZone,
  panes: Map<number, ManagedPaneInternal>
): boolean {
  if (sourcePaneId === targetPaneId) {
    return true
  }
  const source = panes.get(sourcePaneId)
  const target = panes.get(targetPaneId)
  if (!source || !target) {
    return true
  }

  const parent = target.container.parentElement
  if (!parent?.classList.contains('pane-split')) {
    return false
  }
  if (source.container.parentElement !== parent) {
    return false
  }

  const children = findPaneChildren(parent)
  const targetIndex = children.indexOf(target.container)
  const sourceIndex = children.indexOf(source.container)
  if (targetIndex === -1 || sourceIndex === -1) {
    return false
  }

  const isVerticalSplit = parent.classList.contains('is-vertical')
  const zoneIsHorizontal = zone === 'top' || zone === 'bottom'
  if (zoneIsHorizontal === isVerticalSplit) {
    return false
  }
  return zone === 'right' || zone === 'bottom'
    ? sourceIndex === targetIndex + 1
    : sourceIndex === targetIndex - 1
}

export function handlePaneDrop(
  sourcePaneId: number,
  targetPaneId: number,
  zone: DropZone,
  _state: DragReorderState,
  callbacks: DragReorderCallbacks
): void {
  if (sourcePaneId === targetPaneId) {
    return
  }
  const panes = callbacks.getPanes()
  if (isPaneDropNoOp(sourcePaneId, targetPaneId, zone, panes)) {
    return
  }
  if (!panes.has(sourcePaneId) || !panes.has(targetPaneId)) {
    return
  }
  const move = (): void => movePaneNextTo(sourcePaneId, targetPaneId, zone, callbacks)
  if (!callbacks.takePaneDrop?.({ sourcePaneId, targetPaneId, zone }, move)) {
    move()
  }
}

function movePaneNextTo(
  sourcePaneId: number,
  targetPaneId: number,
  zone: DropZone,
  callbacks: DragReorderCallbacks
): void {
  const panes = callbacks.getPanes()
  const source = panes.get(sourcePaneId)
  const target = panes.get(targetPaneId)
  // Why re-read: a taken drop moves later, when either pane may have closed.
  if (!source || !target || callbacks.isDestroyed()) {
    return
  }

  const root = callbacks.getRoot()
  const focusedBefore = captureFocusedElementIn(root)
  const restructure = (): void => {
    const split = root.querySelector<HTMLElement>(':scope > .pane-split')
    const byLeafId = new Map([...panes.values()].map((pane) => [pane.leafId, pane]))
    const drawn = split && snapshotDomTree(split, byLeafId, new Set())
    const layout = drawn && layoutOf(drawn)
    detachPaneFromTree(source, callbacks)
    insertPaneNextTo(source, target, zone, callbacks)
    const movedSplit = root.querySelector<HTMLElement>(':scope > .pane-split')
    if (layout && movedSplit) {
      applySplitRatios(movedSplit, moveLeafBeside(layout, source.leafId, target.leafId, zone))
    }
  }
  // A taken drop can move after the user zoomed a pane.
  if (callbacks.restructureWhileUnzoomed) {
    callbacks.restructureWhileUnzoomed(restructure)
  } else {
    restructure()
  }

  restoreFocusAfterReparent(focusedBefore)

  for (const p of panes.values()) {
    if (!isPaneReparentPending(root, p)) {
      callbacks.safeFit(p)
    }
  }
  callbacks.applyActivePaneStyles()
  updateMultiPaneState(callbacks)
  callbacks.onLayoutChanged?.()
}

function layoutOf(node: DomTreeNode): TerminalPaneLayoutNode {
  return node.kind === 'leaf'
    ? { type: 'leaf', leafId: node.leafId }
    : {
        type: 'split',
        direction: node.direction,
        first: layoutOf(node.first),
        second: layoutOf(node.second),
        ratio: readSplitRatio(node.first.el, node.second.el)
      }
}

function applySplitRatios(split: HTMLElement, node: TerminalPaneLayoutNode): void {
  const [first, second] = findPaneChildren(split)
  if (node.type !== 'split' || !first || !second) {
    return
  }
  const ratio = node.ratio ?? 0.5
  if (Math.abs(readSplitRatio(first, second) - ratio) > SPLIT_RATIO_TOLERANCE) {
    first.style.flex = `${ratio} 1 0%`
    second.style.flex = `${1 - ratio} 1 0%`
  }
  applySplitRatios(first, node.first)
  applySplitRatios(second, node.second)
}

export function showDropOverlay(state: DragReorderState): void {
  if (!state.dropOverlay) {
    const overlay = document.createElement('div')
    overlay.className = 'pane-drop-overlay'
    document.body.appendChild(overlay)
    state.dropOverlay = overlay
  }
  state.dropOverlay.style.display = 'none'
}

export function hideDropOverlay(state: DragReorderState): void {
  if (state.dropOverlay) {
    state.dropOverlay.remove()
    state.dropOverlay = null
  }
}

export function updateMultiPaneState(callbacks: DragReorderCallbacks): void {
  if (callbacks.getPanes().size >= 2) {
    callbacks.getRoot().classList.add('has-multiple-panes')
  } else {
    callbacks.getRoot().classList.remove('has-multiple-panes')
  }
}
