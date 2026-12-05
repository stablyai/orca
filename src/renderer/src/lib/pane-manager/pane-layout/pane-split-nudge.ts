import { MIN_PANE_SIZE } from './pane-divider-drag'
import { findPaneChildren, getSplitDirection } from './pane-tree-equalization'

export type PaneResizeDirection = 'left' | 'right' | 'up' | 'down'

/** A split on the active pane's path to the root, listed nearest first. */
type PaneSplitAncestor = {
  /** `.pane-split.is-vertical`: children sit side by side, so left/right move its dividers. */
  sideBySide: boolean
  branchIndex: number
  childCount: number
}

/** The divider sits between child `beforeIndex` and the next one; `sign` +1 moves it right/down. */
type PaneSplitNudgeTarget = {
  ancestorIndex: number
  beforeIndex: number
  sign: 1 | -1
}

const PANE_RESIZE_STEP_FRACTION = 0.05

/** Ghostty-style resize_split: move the active pane's nearest divider on the direction's axis. */
function resolvePaneSplitNudgeTarget(
  ancestors: readonly PaneSplitAncestor[],
  direction: PaneResizeDirection
): PaneSplitNudgeTarget | null {
  const sideBySide = direction === 'left' || direction === 'right'
  const sign = direction === 'right' || direction === 'down' ? 1 : -1
  let fallback: PaneSplitNudgeTarget | null = null
  for (let ancestorIndex = 0; ancestorIndex < ancestors.length; ancestorIndex++) {
    const { branchIndex, childCount } = ancestors[ancestorIndex]
    if (ancestors[ancestorIndex].sideBySide !== sideBySide || childCount < 2 || branchIndex < 0) {
      continue
    }
    // An outer same-axis split may own the divider on the direction side (e.g. the left edge of a nested right half).
    const towardIndex = sign === 1 ? branchIndex : branchIndex - 1
    if (towardIndex >= 0 && towardIndex < childCount - 1) {
      return { ancestorIndex, beforeIndex: towardIndex, sign }
    }
    // At an edge the other-side divider still moves in the pressed direction, as in Ghostty.
    fallback ??= { ancestorIndex, beforeIndex: sign === 1 ? branchIndex - 1 : branchIndex, sign }
  }
  return fallback
}

/** New pixel sizes of the divider's two neighbors after one step, or null when clamped in place. */
function nudgeSplitNeighborSizes(
  prevSize: number,
  nextSize: number,
  splitSize: number,
  sign: 1 | -1
): { prev: number; next: number } | null {
  const total = prevSize + nextSize
  if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(splitSize)) {
    return null
  }
  const min = Math.min(MIN_PANE_SIZE, total / 2)
  const prev = Math.min(
    Math.max(prevSize + sign * splitSize * PANE_RESIZE_STEP_FRACTION, min),
    total - min
  )
  // Clamping an already-undersized pane must not move the divider against the pressed direction.
  if (sign * (prev - prevSize) <= 0) {
    return null
  }
  return { prev, next: total - prev }
}

function collectSplitAncestors(
  pane: HTMLElement
): { split: HTMLElement; ancestor: PaneSplitAncestor }[] {
  const ancestors: { split: HTMLElement; ancestor: PaneSplitAncestor }[] = []
  let branch = pane
  let split = pane.parentElement
  while (split?.classList.contains('pane-split')) {
    const children = findPaneChildren(split)
    ancestors.push({
      split,
      ancestor: {
        sideBySide: getSplitDirection(split) === 'vertical',
        branchIndex: children.indexOf(branch),
        childCount: children.length
      }
    })
    branch = split
    split = split.parentElement
  }
  return ancestors
}

/** Moves the divider nearest `pane` one step like a drag would; returns its two neighbors, or null for no change. */
export function nudgePaneSplit(
  pane: HTMLElement,
  direction: PaneResizeDirection
): [HTMLElement, HTMLElement] | null {
  const ancestors = collectSplitAncestors(pane)
  const target = resolvePaneSplitNudgeTarget(
    ancestors.map((entry) => entry.ancestor),
    direction
  )
  if (!target) {
    return null
  }
  const { split } = ancestors[target.ancestorIndex]
  const children = findPaneChildren(split)
  const prevEl = children[target.beforeIndex]
  const nextEl = children[target.beforeIndex + 1]
  const sideBySide = direction === 'left' || direction === 'right'
  const measure = (el: HTMLElement): number => {
    const rect = el.getBoundingClientRect()
    return sideBySide ? rect.width : rect.height
  }
  const sizes = nudgeSplitNeighborSizes(
    measure(prevEl),
    measure(nextEl),
    measure(split),
    target.sign
  )
  if (!sizes) {
    return null
  }
  prevEl.style.flex = `${sizes.prev} 1 0%`
  nextEl.style.flex = `${sizes.next} 1 0%`
  return [prevEl, nextEl]
}
