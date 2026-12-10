// Why: serialization drops ratios this close to 0.5, so an apply within it must not write either.
import '../../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'

/** First child's share of a split, read from the two children's flex-grow. */
export function readSplitRatio(first: HTMLElement, second: HTMLElement): number {
  return readFlexSplitRatio(first.style.flex, second.style.flex)
}

export function readFlexSplitRatio(firstFlex: string, secondFlex: string): number {
  const firstGrow = Number.parseFloat(firstFlex) || 1
  const secondGrow = Number.parseFloat(secondFlex) || 1
  const total = firstGrow + secondGrow
  return total > 0 ? firstGrow / total : 0.5
}
