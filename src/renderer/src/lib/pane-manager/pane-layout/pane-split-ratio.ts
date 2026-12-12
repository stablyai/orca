// Why: serialization drops ratios this close to 0.5, so an apply within it must not write either.
import '../../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'

/** Inline flex a pane had before zoom overrode it, so the split ratio survives while expanded. */
export const PRE_ZOOM_FLEX_ATTRIBUTE = 'data-pre-zoom-flex'

function readFlexGrow(el: HTMLElement): number {
  const flex = el.getAttribute(PRE_ZOOM_FLEX_ATTRIBUTE) ?? el.style.flex
  return Number.parseFloat(flex) || 1
}

/** First child's share of a split, read from the two children's flex-grow. */
export function readSplitRatio(first: HTMLElement, second: HTMLElement): number {
  const firstGrow = readFlexGrow(first)
  const secondGrow = readFlexGrow(second)
  const total = firstGrow + secondGrow
  return total > 0 ? firstGrow / total : 0.5
}
