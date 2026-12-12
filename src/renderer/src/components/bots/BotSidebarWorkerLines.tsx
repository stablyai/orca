import React from 'react'
import { AttachedWorktreeCards } from '@/components/sidebar/AttachedWorktreeCards'
import { COMPACT_LINE_STATUS_CENTER } from '@/components/sidebar/worktree-list/rows/indentation'
import { BOT_CHAT_GLYPH_SIZE } from './BotChatOriginIcon'

export const BOT_CHAT_ROW_PADDING_LEFT = 4

/** Centres a line's status dot under its chat's glyph; negative, as the card pads more than a chat row. */
export const BOT_WORKER_LINE_OFFSET =
  BOT_CHAT_ROW_PADDING_LEFT + BOT_CHAT_GLYPH_SIZE / 2 - COMPACT_LINE_STATUS_CENTER

/** A bot's worker lines, under a chat or straight under the bot, all in one status dot column. */
export function BotSidebarWorkerLines(
  props: Omit<React.ComponentProps<typeof AttachedWorktreeCards>, 'compactLine'>
): React.JSX.Element | null {
  if (props.roots.length === 0) {
    return null
  }
  return (
    <div className="flex flex-col gap-1" style={{ marginLeft: BOT_WORKER_LINE_OFFSET }}>
      <AttachedWorktreeCards {...props} compactLine />
    </div>
  )
}
