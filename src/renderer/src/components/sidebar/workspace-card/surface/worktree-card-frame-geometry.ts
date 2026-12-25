import type React from 'react'
import {
  FLUSH_CARD_MIN_CONTENT_INSET,
  NEW_CARD_MIN_CONTENT_INSET,
  getFlushWorktreeCardPaddingLeft,
  getNewCardStyleParentContentMarginLeft
} from '../../worktree-list/rows/indentation'

/** Shape, inset and transitions every sidebar card row shares; inactive rows add `worktree-sidebar-card-hover`.
 *  Only opacity fades: hover and active paint snap with the agent row and host pill, so two cards never look selected (#49241). */
export const WORKTREE_CARD_SURFACE_CLASS_NAME =
  'relative ml-1 cursor-pointer overflow-hidden rounded-lg border border-transparent pr-1.5 outline-none select-none transition-opacity duration-200'

/** Card inset for nesting depth; a leading new-style status lane pulls the content back further. */
export function getWorktreeCardFrameGeometry({
  flushSurface,
  contentIndent,
  statusLane,
  newCardStyle = false
}: {
  flushSurface: boolean
  contentIndent: number
  statusLane: boolean
  newCardStyle?: boolean
}): { cardStyle: React.CSSProperties | undefined; parentContentMarginLeft: number } {
  const minInset =
    newCardStyle && !statusLane ? NEW_CARD_MIN_CONTENT_INSET : FLUSH_CARD_MIN_CONTENT_INSET
  const cardPaddingLeft = flushSurface
    ? getFlushWorktreeCardPaddingLeft(contentIndent, statusLane, minInset)
    : contentIndent > 0
      ? `calc(0.125rem + ${contentIndent}px)`
      : null
  return {
    cardStyle: cardPaddingLeft ? { paddingLeft: cardPaddingLeft } : undefined,
    parentContentMarginLeft:
      flushSurface && statusLane ? getNewCardStyleParentContentMarginLeft(contentIndent) : 0
  }
}
