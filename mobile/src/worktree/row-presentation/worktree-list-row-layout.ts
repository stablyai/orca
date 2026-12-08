const ROW_ACCENT_WIDTH = 2
const INDICATOR_WIDTH = 20
// The row's 16 inset and the 8 between the status column and the text.
const ROW_INSET = 16
const INDICATOR_GAP = 8

/** The workspace row's horizontal grid; section headers and separators line up with it. */
export const WORKTREE_ROW_LAYOUT = {
  accentWidth: ROW_ACCENT_WIDTH,
  /** Left edge of the status-dot column. */
  indicatorInset: ROW_ACCENT_WIDTH + ROW_INSET,
  indicatorWidth: INDICATOR_WIDTH,
  /** Where the row's text starts. */
  textInset: ROW_ACCENT_WIDTH + ROW_INSET + INDICATOR_WIDTH + INDICATOR_GAP
} as const
