import { createMarkdownFenceTracker } from '../../../../../../src/shared/markdown/markdown-fence-scanner'
import {
  isImageRefBlock,
  isTextBlock,
  type NativeChatBlock
} from '../../../../../../src/shared/native-chat/native-chat-types'
import { SHARED_DOCUMENTS_DIRECTORY } from '../../../../share/incoming-share'

// A line that is only a file mention (four spaces in, it is code), in formatNativeChatFileReference's forms: @path, @"path", @'path'.
const MENTION_LINE = /^ {0,3}@(?:"((?:\\"|[^"])+)"|'([^']+)'|([^\s"'@][^\s@]*))\s*$/
// Draw a tile only for something named like a file, or saved by a share; @someone and @org/repo stay text.
const FILE_NAME = /[^/\\]\.[A-Za-z0-9]{1,16}$/
const SHARED_DOCUMENT = new RegExp(`(?:^|[/\\\\])${SHARED_DOCUMENTS_DIRECTORY}[/\\\\][^/\\\\]+$`)

function mentionedFilePath(line: string): string | null {
  const match = MENTION_LINE.exec(line)
  const path = match ? (match[1]?.replace(/\\"/g, '"') ?? match[2] ?? match[3] ?? '') : ''
  return FILE_NAME.test(path) || SHARED_DOCUMENT.test(path) ? path : null
}

// A shared document arrives as its own mention line; draw those as tiles beside the photos.
export function splitUserFileMentions(blocks: readonly NativeChatBlock[]): {
  paths: string[]
  blocks: NativeChatBlock[]
} {
  const paths: string[] = []
  const kept = blocks.flatMap((block): NativeChatBlock[] => {
    if (!isTextBlock(block)) {
      return [block]
    }
    const lines = block.text.split('\n')
    const fence = createMarkdownFenceTracker()
    const rest = lines.filter((line) => {
      if (fence.consume(line) || fence.insideFence) {
        return true
      }
      const path = mentionedFilePath(line)
      if (path) {
        paths.push(path)
      }
      return path === null
    })
    if (rest.length === lines.length) {
      return [block]
    }
    // Drop blank edges but keep the first line's indent, which may mark it as code.
    const text = rest
      .join('\n')
      .trimEnd()
      .replace(/^\s*\n/, '')
    return text ? [{ ...block, text }] : []
  })
  return { paths, blocks: kept }
}

// What a user bubble still writes out once photos and document tiles are drawn above it.
export function withoutUserAttachments(blocks: readonly NativeChatBlock[]): NativeChatBlock[] {
  return splitUserFileMentions(blocks).blocks.filter((block) => !isImageRefBlock(block))
}
