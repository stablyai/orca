/** Data attributes marking user-message markdown roots and leaf blocks for pressed-paragraph targeting on web. */
export const MOBILE_MARKDOWN_BLOCKS_ATTR = 'data-native-chat-markdown-blocks'
export const MOBILE_MARKDOWN_BLOCK_OFFSET_ATTR = 'data-native-chat-block-offset'
export const MOBILE_MARKDOWN_SOURCE_LINES_ATTR = 'data-native-chat-source-lines'

export type MarkdownNodeLinePosition = {
  start?: { line?: number }
  end?: { line?: number }
}

export function mobileMarkdownRootDataSet(blockOffset?: number): Record<string, string> {
  return blockOffset !== undefined && Number.isInteger(blockOffset) && blockOffset >= 0
    ? {
        nativeChatMarkdownBlocks: '',
        nativeChatBlockOffset: String(blockOffset)
      }
    : { nativeChatMarkdownBlocks: '' }
}

export function mobileMarkdownSourceLinesDataSet(
  position?: MarkdownNodeLinePosition
): { dataSet: Record<string, string> } | undefined {
  const startLine = position?.start?.line
  const endLine = position?.end?.line
  if (
    typeof startLine !== 'number' ||
    typeof endLine !== 'number' ||
    startLine < 1 ||
    endLine < startLine
  ) {
    return undefined
  }
  return {
    dataSet: { nativeChatSourceLines: `${startLine - 1}:${endLine}` }
  }
}
