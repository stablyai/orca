import type React from 'react'
import {
  COMPACT_CARD_LEADING_ICON_INSET,
  COMPACT_CARD_TITLE_COLUMN_INSET,
  FLUSH_CARD_MIN_CONTENT_INSET,
  NEW_CARD_MIN_CONTENT_INSET,
  getFlushWorktreeCardPaddingLeft,
  getNewCardStyleParentContentMarginLeft
} from '../../worktree-list/rows/indentation'

/** Shape, inset and transitions every sidebar card row shares; inactive rows add `worktree-sidebar-card-hover`.
 *  Only opacity fades: hover and active paint snap with the agent row and host pill, so two cards never look selected (#49241). */
export const WORKTREE_CARD_SURFACE_CLASS_NAME =
  'relative ml-1 cursor-pointer overflow-hidden rounded-lg border border-transparent pr-1.5 outline-none select-none transition-opacity duration-200'

/** Compact density applies only to the Projects workspace list, never Bots (`compactLine`) or right-sidebar panels (`affiliateListMode`). */
export function isCompactSidebarCard(card: {
  compactLine: boolean
  affiliateListMode: boolean
  settings: { compactSidebarDensity?: boolean } | null | undefined
}): boolean {
  return (
    !card.compactLine && !card.affiliateListMode && card.settings?.compactSidebarDensity === true
  )
}

/** Card inset for nesting depth; a leading new-style status lane pulls the content back further. */
export function getWorktreeCardFrameGeometry({
  flushSurface,
  contentIndent,
  statusLane,
  newCardStyle = false,
  compactDensity = false,
  leadingIcon = false
}: {
  flushSurface: boolean
  contentIndent: number
  statusLane: boolean
  newCardStyle?: boolean
  compactDensity?: boolean
  leadingIcon?: boolean
}): { cardStyle: React.CSSProperties | undefined; parentContentMarginLeft: number } {
  const minInset =
    newCardStyle && !statusLane ? NEW_CARD_MIN_CONTENT_INSET : FLUSH_CARD_MIN_CONTENT_INSET
  const compactAlignedPaddingLeft =
    compactDensity && flushSurface && newCardStyle && !statusLane && contentIndent > 0
      ? `${leadingIcon ? COMPACT_CARD_LEADING_ICON_INSET : COMPACT_CARD_TITLE_COLUMN_INSET}px`
      : null
  const cardPaddingLeft =
    compactAlignedPaddingLeft ??
    (flushSurface
      ? getFlushWorktreeCardPaddingLeft(contentIndent, statusLane, minInset)
      : contentIndent > 0
        ? `calc(0.125rem + ${contentIndent}px)`
        : null)
  return {
    cardStyle: cardPaddingLeft ? { paddingLeft: cardPaddingLeft } : undefined,
    parentContentMarginLeft:
      flushSurface && statusLane ? getNewCardStyleParentContentMarginLeft(contentIndent) : 0
  }
}
