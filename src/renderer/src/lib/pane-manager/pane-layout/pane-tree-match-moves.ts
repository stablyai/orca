import type { TerminalPaneLayoutNode } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { SPLIT_RATIO_TOLERANCE } from '../../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import type { PaneManagerHost } from '../pane-manager-host'
import type { ManagedPaneInternal } from '../pane-manager-types'
import { disposeDivider, disposeDividersIn } from './pane-divider'
import { updateMultiPaneState } from './pane-drag-reorder'
import {
  captureFocusedElementIn,
  preparePanesForReparent,
  restoreFocusAfterReparent,
  scheduleReparentReattach
} from './pane-reparent-reattach'
import { readSplitRatio } from './pane-split-ratio'
import { applyPaneFlexStyle, applyPaneRootFillStyle } from './pane-tree-ops'
import {
  collectPlanRetention,
  collectRetiredSplits,
  planReconcile,
  snapshotDomTree,
  type DomSplitNode,
  type ReconcilePlanNode
} from './pane-tree-reconcile-plan'

function leafIdsOf(node: TerminalPaneLayoutNode, into: string[] = []): string[] {
  if (node.type === 'leaf') {
    into.push(node.leafId)
  } else {
    leafIdsOf(node.first, into)
    leafIdsOf(node.second, into)
  }
  return into
}

function normalizeSplitRatio(ratio: number | undefined): number {
  return ratio !== undefined && ratio > 0 && ratio < 1 ? ratio : 0.5
}

function applySplitChildFlexStyle(split: HTMLElement): void {
  split.style.flex = '1 1 0%'
  split.style.minWidth = '0'
  split.style.minHeight = '0'
  split.style.position = ''
  split.style.inset = ''
  split.style.overflow = 'hidden'
}

function isKeptInPlace(node: ReconcilePlanNode): boolean {
  return node.kind === 'leaf' ? node.stationary : node.reusedDom !== null
}

function preferredStationaryLeafId(
  host: PaneManagerHost,
  focusedBefore: HTMLElement | null
): string | null {
  const focusedPaneEl = focusedBefore?.closest?.('.pane[data-leaf-id]')
  if (focusedPaneEl instanceof HTMLElement && focusedPaneEl.dataset.leafId) {
    return focusedPaneEl.dataset.leafId
  }
  const activePaneId = host.getActivePaneId()
  if (activePaneId !== null) {
    return host.panes.get(activePaneId)?.leafId ?? null
  }
  return null
}

/** Reshape matching mounted leaves in place without recreating terminals or detaching untouched subtrees. Reject leaf mismatches unchanged and emit no layout edit/pushback for host-owned shape. */
export function movePanesToMatchTree(
  host: PaneManagerHost,
  layout: TerminalPaneLayoutNode
): boolean {
  const callbacks = host.getDragCallbacks()
  const paneByLeafId = new Map<string, ManagedPaneInternal>()
  for (const pane of host.panes.values()) {
    paneByLeafId.set(pane.leafId, pane)
  }
  const leafIds = leafIdsOf(layout)
  if (
    leafIds.length === 0 ||
    leafIds.length !== paneByLeafId.size ||
    new Set(leafIds).size !== paneByLeafId.size ||
    leafIds.some((id) => !paneByLeafId.has(id))
  ) {
    return false
  }

  const top = host.root.firstElementChild
  const seenDomLeaves = new Set<string>()
  const snapshot =
    top instanceof HTMLElement ? snapshotDomTree(top, paneByLeafId, seenDomLeaves) : null
  const validDom = snapshot && seenDomLeaves.size === paneByLeafId.size ? snapshot : null

  const focusedBefore = captureFocusedElementIn(host.root)
  const plan = planReconcile(
    layout,
    validDom,
    paneByLeafId,
    preferredStationaryLeafId(host, focusedBefore)
  )

  const stationaryPanes = new Set<ManagedPaneInternal>()
  const reusedSplits = new Set<HTMLElement>()
  collectPlanRetention(plan, stationaryPanes, reusedSplits)

  const movedPanes: ManagedPaneInternal[] = []
  for (const pane of host.panes.values()) {
    if (!stationaryPanes.has(pane)) {
      movedPanes.push(pane)
    }
  }
  const movedPaneSet = new Set<ManagedPaneInternal>(movedPanes)

  const retiredSplits: DomSplitNode[] = []
  if (validDom) {
    collectRetiredSplits(validDom, reusedSplits, retiredSplits)
  }

  // Dispose WebGL and snapshot scroll only for panes that actually move, then detach moved nodes and retired splits before inserting so no sibling steals another's slot.
  preparePanesForReparent(host.root, movedPanes)
  for (const pane of movedPanes) {
    pane.container.remove()
  }
  if (validDom) {
    for (const retired of retiredSplits) {
      disposeDivider(retired.divider)
      retired.el.remove()
    }
  } else {
    disposeDividersIn(host.root)
  }

  const affectedSplits: HTMLElement[] = []

  const execute = (node: ReconcilePlanNode, isRoot: boolean): HTMLElement => {
    if (node.kind === 'leaf') {
      const el = node.pane.container
      if (isRoot) {
        if (!node.stationary || el.parentElement !== host.root) {
          applyPaneRootFillStyle(el)
        }
      } else if (!node.stationary) {
        applyPaneFlexStyle(el)
      }
      return el
    }

    const isVertical = node.target.direction === 'vertical'
    const ratio = normalizeSplitRatio(node.target.ratio)

    if (!node.reusedDom) {
      const split = document.createElement('div')
      split.className = `pane-split ${isVertical ? 'is-vertical' : 'is-horizontal'}`
      split.style.display = 'flex'
      split.style.flexDirection = isVertical ? 'row' : 'column'
      if (isRoot) {
        applyPaneRootFillStyle(split)
      } else {
        applySplitChildFlexStyle(split)
      }
      const divider = host.createDivider(isVertical)
      const firstEl = execute(node.first, false)
      const secondEl = execute(node.second, false)
      firstEl.style.flex = `${ratio} 1 0%`
      secondEl.style.flex = `${1 - ratio} 1 0%`
      split.append(firstEl, divider, secondEl)
      return split
    }

    const split = node.reusedDom.el
    let divider = node.reusedDom.divider
    const orientationChanged = node.reusedDom.direction !== node.target.direction
    if (orientationChanged) {
      split.classList.toggle('is-vertical', isVertical)
      split.classList.toggle('is-horizontal', !isVertical)
      split.style.flexDirection = isVertical ? 'row' : 'column'
      const nextDivider = host.createDivider(isVertical)
      disposeDivider(divider)
      split.replaceChild(nextDivider, divider)
      divider = nextDivider
    }

    const firstEl = execute(node.first, false)
    const secondEl = execute(node.second, false)

    if (node.alignment === 'keep-first-as-second') {
      // secondEl stayed attached in split; insert firstEl and divider before it without detaching secondEl.
      split.insertBefore(firstEl, secondEl)
      split.insertBefore(divider, secondEl)
    } else if (node.alignment === 'keep-second-as-first') {
      // firstEl stayed attached in split; move divider and secondEl after it without detaching firstEl.
      split.appendChild(divider)
      split.appendChild(secondEl)
    } else {
      if (firstEl.parentElement !== split) {
        split.insertBefore(firstEl, divider)
      }
      if (secondEl.parentElement !== split) {
        split.appendChild(secondEl)
      }
    }

    const childrenChanged =
      node.alignment !== 'normal' || !isKeptInPlace(node.first) || !isKeptInPlace(node.second)
    const ratioChanged = Math.abs(readSplitRatio(firstEl, secondEl) - ratio) > SPLIT_RATIO_TOLERANCE
    if (childrenChanged || ratioChanged) {
      firstEl.style.flex = `${ratio} 1 0%`
      secondEl.style.flex = `${1 - ratio} 1 0%`
    }
    if (orientationChanged || childrenChanged || ratioChanged) {
      affectedSplits.push(split)
    }
    return split
  }

  const nextTop = execute(plan, true)
  if (nextTop.parentElement !== host.root) {
    host.root.replaceChildren(nextTop)
  }

  restoreFocusAfterReparent(focusedBefore)

  // Refit stationary panes whose enclosing split changed orientation, ratio, or siblings; moved panes fit once in the coalesced reparent rAF.
  const refittedStationary = new Set<ManagedPaneInternal>()
  for (const split of affectedSplits) {
    for (const paneEl of split.querySelectorAll<HTMLElement>('.pane[data-pane-id]')) {
      const pane = host.panes.get(Number(paneEl.dataset.paneId))
      if (pane && !movedPaneSet.has(pane) && !refittedStationary.has(pane)) {
        refittedStationary.add(pane)
        callbacks.safeFit(pane)
      }
    }
  }

  scheduleReparentReattach(callbacks)
  callbacks.applyActivePaneStyles()
  updateMultiPaneState(callbacks)
  // Swapping equal-sized panes changes their positions without firing ResizeObserver.
  host.options.onHostPaneReorder?.()
  return true
}
