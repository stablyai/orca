import React from 'react'
import { AttachedWorktreeCards } from '@/components/sidebar/AttachedWorktreeCards'
import {
  NEW_CARD_MIN_CONTENT_INSET,
  WORKTREE_CARD_SURFACE_LEFT_INSET
} from '@/components/sidebar/worktree-list/rows/indentation'
import { BOT_CHAT_GLYPH_SIZE } from './BotChatOriginIcon'

export const BOT_CHAT_ROW_PADDING_LEFT = 4
// A chat row's `gap-1.5`.
const BOT_CHAT_ROW_GAP = 6
// Where a compact line's name starts in its row; the last 4 is the card's `pl-1` before the name.
const COMPACT_LINE_NAME_INSET = WORKTREE_CARD_SURFACE_LEFT_INSET + NEW_CARD_MIN_CONTENT_INSET + 4

/** Starts a line's name under its chat's title. */
export const BOT_WORKER_LINE_OFFSET =
  BOT_CHAT_ROW_PADDING_LEFT + BOT_CHAT_GLYPH_SIZE + BOT_CHAT_ROW_GAP - COMPACT_LINE_NAME_INSET

/** A bot's worker lines, under a chat or straight under the bot, all in one column. */
export function BotSidebarWorkerLines({
  children,
  ...lines
}: Omit<React.ComponentProps<typeof AttachedWorktreeCards>, 'compactLine'> & {
  /** Follows the lines, in their column. */
  children?: React.ReactNode
}): React.JSX.Element | null {
  if (lines.roots.length === 0 && !children) {
    return null
  }
  return (
    <div className="flex flex-col gap-1" style={{ marginLeft: BOT_WORKER_LINE_OFFSET }}>
      <AttachedWorktreeCards {...lines} compactLine />
      {children}
    </div>
  )
}
