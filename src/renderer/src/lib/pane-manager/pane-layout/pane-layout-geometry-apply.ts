import type { TerminalPaneLayoutNode } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { PaneManagerHost } from '../pane-manager-host'
import type { ManagedPaneInternal } from '../pane-manager-types'
import { movePanesToMatchTree } from './pane-tree-match-moves'
import { disposeDivider } from './pane-divider'
import { findPaneChildren } from './pane-tree-equalization'
import { safeFit } from '../terminal-fit/pane-fit'
import { readSplitRatio } from './pane-split-ratio'
import { SPLIT_RATIO_TOLERANCE } from '../../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'

type GeometryWrite = {
  split: HTMLElement
  first: HTMLElement
  second: HTMLElement
  divider: HTMLElement
  isVertical: boolean
  ratio: number
  flipOrientation: boolean
  writeRatio: boolean
}

function findDividers(split: HTMLElement): HTMLElement[] {
  return Array.from(split.children).filter(
    (child): child is HTMLElement =>
      child instanceof HTMLElement && child.classList.contains('pane-divider')
  )
}

type PlanGeometryResult = 'ok' | 'zoomed' | 'mismatch'

function hasZoomedSplit(el: HTMLElement): boolean {
  if (!el.classList.contains('pane-split')) {
    return false
  }
  for (const child of findPaneChildren(el)) {
    if (child.style.display === 'none' || hasZoomedSplit(child)) {
      return true
    }
  }
  return false
}

/** Reject mismatched DOM trees before applying any geometry. */
function planGeometryWrites(
  node: TerminalPaneLayoutNode,
  el: HTMLElement,
  writes: GeometryWrite[]
): PlanGeometryResult {
  if (node.type === 'leaf') {
    return el.classList.contains('pane') && el.dataset.leafId === node.leafId ? 'ok' : 'mismatch'
  }
  if (!el.classList.contains('pane-split')) {
    return 'mismatch'
  }
  const [first, second, extra] = findPaneChildren(el)
  const [divider, extraDivider] = findDividers(el)
  if (!first || !second || extra || !divider || extraDivider) {
    return 'mismatch'
  }
  // Zoom owns sibling visibility/flex; collapse would overwrite geometry applied while zoomed.
  if (first.style.display === 'none' || second.style.display === 'none') {
    return 'zoomed'
  }
  const firstResult = planGeometryWrites(node.first, first, writes)
  if (firstResult !== 'ok') {
    return firstResult
  }
  const secondResult = planGeometryWrites(node.second, second, writes)
  if (secondResult !== 'ok') {
    return secondResult
  }
  const isVertical = node.direction === 'vertical'
  const flipOrientation = el.classList.contains('is-vertical') !== isVertical
  // Match replay’s wrapInSplit fallback to equal halves for invalid ratios.
  const ratio = node.ratio !== undefined && node.ratio > 0 && node.ratio < 1 ? node.ratio : 0.5
  const writeRatio = Math.abs(readSplitRatio(first, second) - ratio) > SPLIT_RATIO_TOLERANCE
  if (flipOrientation || writeRatio) {
    writes.push({
      split: el,
      first,
      second,
      divider,
      isVertical,
      ratio,
      flipOrientation,
      writeRatio
    })
  }
  return 'ok'
}

function flipSplitOrientation(
  write: GeometryWrite,
  createDivider: (isVertical: boolean) => HTMLElement
): void {
  const { split, isVertical } = write
  split.classList.toggle('is-vertical', isVertical)
  split.classList.toggle('is-horizontal', !isVertical)
  split.style.flexDirection = isVertical ? 'row' : 'column'
  // Orientation changes need a new divider because its drag axis is bound at creation.
  disposeDivider(write.divider)
  split.replaceChild(createDivider(isVertical), write.divider)
}

/** Apply host orientation/ratios without replacing terminals. Require matching leaves/tree and no zoom; followFrameTree first reshapes the same leaves. Return whether geometry changed. */
export function applyPaneLayoutGeometry(
  host: PaneManagerHost,
  layout: TerminalPaneLayoutNode,
  followFrameTree = false
): boolean {
  const top = host.root.firstElementChild
  if (!(top instanceof HTMLElement) || hasZoomedSplit(top)) {
    return false
  }
  const writes: GeometryWrite[] = []
  const planResult = planGeometryWrites(layout, top, writes)
  if (planResult === 'zoomed') {
    return false
  }
  if (planResult === 'mismatch') {
    return followFrameTree ? movePanesToMatchTree(host, layout) : false
  }
  if (writes.length === 0) {
    return false
  }
  for (const write of writes) {
    if (write.flipOrientation) {
      flipSplitOrientation(write, host.createDivider)
    }
    if (write.writeRatio) {
      write.first.style.flex = `${write.ratio} 1 0%`
      write.second.style.flex = `${1 - write.ratio} 1 0%`
    }
  }
  const refitted = new Set<ManagedPaneInternal>()
  for (const write of writes) {
    for (const paneEl of write.split.querySelectorAll<HTMLElement>('.pane[data-pane-id]')) {
      const pane = host.panes.get(Number(paneEl.dataset.paneId))
      if (pane && !refitted.has(pane)) {
        refitted.add(pane)
        safeFit(pane)
      }
    }
  }
  return true
}
