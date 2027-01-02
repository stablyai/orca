import { readPrefersReducedMotion } from '@/hooks/theme/usePrefersReducedMotion'
import { findPaneChildren, getSplitDirection } from './pane-tree-equalization'
import { queuePaneMotion, type PaneFrame } from './pane-motion'

/** Animate the boxes after the whole frame has applied its ratios. Inline flex stays authoritative. */
export function preparePaneMotion(
  root: HTMLElement,
  source: HTMLElement,
  direction: 'vertical' | 'horizontal',
  change: 'split' | 'close' = 'split'
): void {
  if (readPrefersReducedMotion() || root.hasAttribute('data-pane-zoomed') || !root.isConnected) {
    return
  }
  const vertical = direction === 'vertical'
  const axis = vertical ? 'width' : 'height'
  const boxes = () => root.querySelectorAll<HTMLElement>('.pane, .pane-split')
  const before = new Map<HTMLElement, number>()
  for (const el of boxes()) {
    before.set(el, el.getBoundingClientRect()[axis])
  }
  const size = before.get(source)
  if (!size) {
    return
  }
  const parent = source.parentElement
  const sibling =
    change === 'close' && parent ? findPaneChildren(parent).find((el) => el !== source) : null
  const leading = parent?.firstElementChild === source
  queuePaneMotion(root, () => {
    if (change === 'split' && !root.contains(source)) {
      return []
    }
    const frames: PaneFrame[] = []
    const splits = new Set<HTMLElement>()
    for (const el of boxes()) {
      const from = before.get(el) ?? 0
      const to = el.getBoundingClientRect()[axis]
      if (!to || (el !== sibling && Math.abs(to - from) < 0.5)) {
        continue
      }
      const split = el.parentElement
      if (split?.classList.contains('pane-split') && getSplitDirection(split) === direction) {
        splits.add(split)
      }
      // Keep the terminal at its final grid size while its parent uncovers it.
      const terminal =
        el.classList.contains('pane') && el.querySelector<HTMLElement>(':scope > .xterm-container')
      if (terminal) {
        const fixed = { [axis]: `${terminal.getBoundingClientRect()[axis]}px` }
        frames.push([terminal, fixed, fixed])
      }
    }
    if (sibling && parent && root.contains(sibling)) {
      // The promoted sibling fills the old split. Uncover it from the closing edge.
      before.set(sibling, before.get(parent)!)
      const edge = vertical ? (leading ? 'Left' : 'Right') : leading ? 'Top' : 'Bottom'
      const fill = {
        backgroundClip: 'padding-box',
        [`border${edge}Color`]: 'var(--orca-pane-surface)'
      }
      const width = `border${edge}Width`
      frames.push([sibling, { ...fill, [width]: `${size}px` }, { ...fill, [width]: '0px' }])
    } else if (source.parentElement) {
      before.set(source.parentElement, size)
    }
    // Fix both halves together so a fractional flex-grow can't claim the free space mid-frame.
    for (const split of splits) {
      for (const child of findPaneChildren(split)) {
        const from = before.get(child)
        // Keep focus from scrolling the clipped grid or the divider's grab area into view.
        const fixed = from === undefined ? { flexGrow: 0, overflow: 'clip' } : { flexGrow: 0 }
        const start = from === undefined ? 'var(--divider-grab-reach, 7px)' : `${from}px`
        frames.push([
          child,
          { ...fixed, flexBasis: start },
          { ...fixed, flexBasis: `${child.getBoundingClientRect()[axis]}px` }
        ])
      }
    }
    return frames
  })
}
