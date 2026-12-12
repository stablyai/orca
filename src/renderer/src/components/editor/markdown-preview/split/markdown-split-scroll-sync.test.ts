import { describe, expect, it } from 'vitest'
import {
  pickSourceLineForScrollTop,
  pickSyncBlockForLine,
  type MarkdownSyncBlock
} from './markdown-split-scroll-sync'

const blocks: MarkdownSyncBlock[] = [
  { startLine: 1, endLine: 1, top: 0 },
  { startLine: 3, endLine: 8, top: 40 },
  { startLine: 10, endLine: 12, top: 300 }
]

describe('pickSyncBlockForLine', () => {
  it('picks the block that contains the line', () => {
    expect(pickSyncBlockForLine(blocks, 5)?.startLine).toBe(3)
  })

  it('picks the preceding block for a blank line between blocks', () => {
    expect(pickSyncBlockForLine(blocks, 9)?.startLine).toBe(3)
  })

  it('returns null when the line precedes every block, such as frontmatter', () => {
    expect(pickSyncBlockForLine([{ startLine: 5, endLine: 6, top: 20 }], 2)).toBeNull()
  })

  it('returns the last block for lines past the end', () => {
    expect(pickSyncBlockForLine(blocks, 999)?.startLine).toBe(10)
  })

  it('returns null for an empty document', () => {
    expect(pickSyncBlockForLine([], 1)).toBeNull()
  })
})

describe('pickSourceLineForScrollTop', () => {
  it('returns the first block line at the top of the scroller', () => {
    expect(pickSourceLineForScrollTop(blocks, 0)).toBe(1)
  })

  it('returns the block whose top the scroll position has passed', () => {
    expect(pickSourceLineForScrollTop(blocks, 120)).toBe(3)
    expect(pickSourceLineForScrollTop(blocks, 300)).toBe(10)
  })

  it('returns null with no blocks', () => {
    expect(pickSourceLineForScrollTop([], 50)).toBeNull()
  })
})
