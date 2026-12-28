type PaneSize = Pick<DOMRectReadOnly, 'width' | 'height'>

/** Bisect the longer axis so both panes keep as much of their shorter axis as possible. */
export function smartPaneSplitSide({ width, height }: PaneSize): 'right' | 'bottom' {
  return width >= height ? 'right' : 'bottom'
}
