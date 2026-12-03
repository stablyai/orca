/** Space between the editor's first line and the chrome above it (tab strip or breadcrumb row). */
export const MONACO_TOP_PADDING = { top: 6 } as const

/**
 * In a framed group card, the editor stops above the card's rounded bottom corners so its
 * scrollbars and minimap are never clipped; the gap is painted with the editor's own background.
 */
export const MONACO_CARD_INSET_CLASS =
  'code-editor-backdrop bg-editor-surface [.tab-group-card_&]:pb-(--card-frame-inner-radius)'
