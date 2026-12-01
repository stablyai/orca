import { editorTextOfFileText } from './mobile-file-preview-line-endings'
import {
  textOffsetForLineColumn,
  type MobileFilePreviewLineColumn
} from './mobile-file-preview-line-column'

const MAX_BLOCK_LINES = 24
const MAX_BLOCK_CHARS = 4_096

type SourceBlock = {
  start: number
  end: number
  lineCount: number
}

export function buildMobileFilePreviewBlocks(
  content: string,
  target: MobileFilePreviewLineColumn | null,
  contiguous: boolean
) {
  const text = editorTextOfFileText(content)
  const targetOffset = target ? textOffsetForLineColumn(text, target) : 0
  const blocks: SourceBlock[] = []
  let start = 0
  let lineStart = 0
  let lineCount = 0
  let targetBlock = 0

  for (;;) {
    const newline = text.indexOf('\n', lineStart)
    const end = newline === -1 ? text.length : newline
    if (
      !contiguous &&
      lineCount > 0 &&
      (lineCount === MAX_BLOCK_LINES || end - start > MAX_BLOCK_CHARS)
    ) {
      blocks.push({ start, end: lineStart - 1, lineCount })
      start = lineStart
      lineCount = 0
    }
    if (lineStart <= targetOffset) {
      targetBlock = blocks.length
    }
    lineCount++
    if (newline === -1) {
      blocks.push({ start, end, lineCount })
      return { text, blocks, targetBlock, targetOffset }
    }
    lineStart = newline + 1
  }
}

export type MobileFilePreviewBlocks = ReturnType<typeof buildMobileFilePreviewBlocks>
