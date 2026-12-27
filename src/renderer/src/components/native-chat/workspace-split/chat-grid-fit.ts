import type { WorkspaceChatSplit } from './workspace-chat-split'

// Include the header and leave room for the compact composer and its send row.
const MIN_WIDTH = 96
const MIN_HEIGHT = 230

export function chatGridSize(layout: WorkspaceChatSplit['layout'], count: number) {
  const columns =
    layout === 'horizontal' ? count : layout === 'vertical' ? 1 : Math.ceil(Math.sqrt(count))
  return { columns, rows: Math.ceil(count / columns) }
}

export function fitChatGrid(
  layout: WorkspaceChatSplit['layout'],
  count: number,
  size: { width: number; height: number } | null
) {
  const preferred = chatGridSize(layout, count)
  const across = size ? Math.max(1, Math.floor((size.width + 1) / (MIN_WIDTH + 1))) : count
  const down = size ? Math.max(1, Math.floor((size.height + 1) / (MIN_HEIGHT + 1))) : count
  const fits = preferred.columns <= across && preferred.rows <= down
  const columns = fits
    ? preferred.columns
    : Math.min(across, Math.max(Math.ceil(Math.sqrt(count)), Math.ceil(count / down)))
  const rows = Math.ceil(count / columns)
  return {
    fits,
    columns,
    rows,
    minWidth: columns * (MIN_WIDTH + 1) - 1,
    minHeight: rows * (MIN_HEIGHT + 1) - 1
  }
}
