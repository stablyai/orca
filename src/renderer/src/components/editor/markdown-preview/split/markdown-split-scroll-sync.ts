export type MarkdownSyncBlock = { startLine: number; endLine: number; top: number }

/** The last block that starts at or before `line`; null when `line` precedes every block. */
export function pickSyncBlockForLine(
  blocks: readonly MarkdownSyncBlock[],
  line: number
): MarkdownSyncBlock | null {
  let match: MarkdownSyncBlock | null = null
  for (const block of blocks) {
    if (block.startLine > line) {
      break
    }
    match = block
  }
  return match
}

/** The source line of the block at the top of the preview viewport; null when there are no blocks. */
export function pickSourceLineForScrollTop(
  blocks: readonly MarkdownSyncBlock[],
  scrollTop: number
): number | null {
  if (blocks.length === 0) {
    return null
  }
  let match = blocks[0]
  for (const block of blocks) {
    if (block.top > scrollTop + 1) {
      break
    }
    match = block
  }
  return match.startLine
}

/** Top-level preview blocks in document order, with `top` measured inside the scroll container. */
export function readMarkdownSyncBlocks(scroller: HTMLElement): MarkdownSyncBlock[] {
  const scrollerTop = scroller.getBoundingClientRect().top
  const blocks: MarkdownSyncBlock[] = []
  for (const node of scroller.querySelectorAll<HTMLElement>('[data-sync-line]')) {
    const startLine = Number(node.dataset.syncLine)
    if (!Number.isFinite(startLine)) {
      continue
    }
    blocks.push({
      startLine,
      endLine: Number(node.dataset.syncEndLine ?? startLine),
      top: node.getBoundingClientRect().top - scrollerTop + scroller.scrollTop
    })
  }
  return blocks.sort((a, b) => a.startLine - b.startLine)
}
