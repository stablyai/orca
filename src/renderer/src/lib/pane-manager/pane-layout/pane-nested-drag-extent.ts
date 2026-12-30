import { readSplitRatio } from './pane-split-ratio'
import { findPaneChildren, getSplitDirection } from './pane-tree-equalization'

export const MIN_PANE_SIZE = 50

type NestedSplit = {
  element: HTMLElement
  first: HTMLElement
  second: HTMLElement
  firstExtent: PaneDragExtent
  secondExtent: PaneDragExtent
  /** Set when the split runs along the drag axis, so the drag resizes its children. */
  sharedAxis: {
    ratio: number
    dividerSize: number
    firstFlex: string
    secondFlex: string
    adjusted: boolean
  } | null
}

/** A pane subtree along the drag axis, captured once so pointer moves never measure the DOM. */
export type PaneDragExtent = {
  minimum: number
  /** Like `minimum`, but a pane that starts smaller keeps its size instead of jumping. */
  floor: number
  split: NestedSplit | null
}

export function capturePaneDragExtent(
  pane: HTMLElement,
  size: number,
  direction: 'vertical' | 'horizontal'
): PaneDragExtent {
  const [first, second] = pane.classList.contains('pane-split') ? findPaneChildren(pane) : []
  if (!first || !second) {
    return { minimum: MIN_PANE_SIZE, floor: Math.min(MIN_PANE_SIZE, size), split: null }
  }

  if (getSplitDirection(pane) !== direction) {
    const firstExtent = capturePaneDragExtent(first, size, direction)
    const secondExtent = capturePaneDragExtent(second, size, direction)
    return {
      minimum: Math.max(firstExtent.minimum, secondExtent.minimum),
      floor: Math.max(firstExtent.floor, secondExtent.floor),
      split: { element: pane, first, second, firstExtent, secondExtent, sharedAxis: null }
    }
  }

  const ratio = readSplitRatio(first, second)
  const dividerRect = first.nextElementSibling?.getBoundingClientRect()
  const dividerSize = (direction === 'vertical' ? dividerRect?.width : dividerRect?.height) ?? 0
  const available = Math.max(0, size - dividerSize)
  const firstExtent = capturePaneDragExtent(first, available * ratio, direction)
  const secondExtent = capturePaneDragExtent(second, available * (1 - ratio), direction)
  return {
    minimum: dividerSize + firstExtent.minimum + secondExtent.minimum,
    floor: Math.min(size, dividerSize + firstExtent.floor + secondExtent.floor),
    split: {
      element: pane,
      first,
      second,
      firstExtent,
      secondExtent,
      sharedAxis: {
        ratio,
        dividerSize,
        firstFlex: first.style.flex,
        secondFlex: second.style.flex,
        adjusted: false
      }
    }
  }
}

function getFirstChildSize(
  available: number,
  ratio: number,
  first: number,
  second: number
): number {
  if (available < first + second) {
    return (available * first) / (first + second)
  }
  return Math.min(Math.max(available * ratio, first), available - second)
}

/** Keeps each nested ratio, except where it would push a pane below its floor. */
export function resizeNestedPanes(extent: PaneDragExtent | null, size: number): void {
  if (!extent?.split) {
    return
  }
  const { element, first, second, firstExtent, secondExtent, sharedAxis } = extent.split
  if (!sharedAxis) {
    resizeNestedPanes(firstExtent, size)
    resizeNestedPanes(secondExtent, size)
    return
  }
  // A pane closed mid-drag promotes its sibling out of this split.
  if (first.parentElement !== element || second.parentElement !== element) {
    return
  }

  const available = Math.max(0, size - sharedAxis.dividerSize)
  const preferred = available * sharedAxis.ratio
  const firstSize = getFirstChildSize(
    available,
    sharedAxis.ratio,
    firstExtent.floor,
    secondExtent.floor
  )
  // Ignore float noise so an ordinary drag leaves nested ratios untouched.
  if (available > 0 && Math.abs(firstSize - preferred) > 0.01) {
    first.style.flex = `${firstSize / available} 1 0%`
    second.style.flex = `${1 - firstSize / available} 1 0%`
    sharedAxis.adjusted = true
  } else {
    restoreSplitFlex(extent.split)
  }
  resizeNestedPanes(firstExtent, firstSize)
  resizeNestedPanes(secondExtent, available - firstSize)
}

function restoreSplitFlex({ element, first, second, sharedAxis }: NestedSplit): void {
  if (
    !sharedAxis?.adjusted ||
    first.parentElement !== element ||
    second.parentElement !== element
  ) {
    return
  }
  first.style.flex = sharedAxis.firstFlex
  second.style.flex = sharedAxis.secondFlex
  sharedAxis.adjusted = false
}

export function restoreNestedPanes(extent: PaneDragExtent | null): void {
  if (!extent?.split) {
    return
  }
  restoreSplitFlex(extent.split)
  restoreNestedPanes(extent.split.firstExtent)
  restoreNestedPanes(extent.split.secondExtent)
}
