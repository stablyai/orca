import {
  nativeChatOutputFileLinkPath,
  nativeChatOutputFiles,
  type NativeChatOutputFiles
} from '../../../../shared/native-chat/media/native-chat-output-files'
import { nativeChatToolImageReadPath } from '../../../../shared/native-chat/tools/native-chat-tool-viewed-images'
import { storeToolOutputFiles } from '../../../native-chat/agent-session-attachments/tool-output-files'
import type { ClaudeToolResult, ClaudeToolUse } from './claude-structured-item-translation'

const SAVED_FILE_START = /^\[(?:Audio|Resource) from /
const FILE_LINK = /^\[Resource link: [^\n]*\] (file:\S+)/i

/** Claude saves an MCP tool's audio and blobs to disk and puts this line in their place. */
function savedFilePath(text: string): string | undefined {
  const source = SAVED_FILE_START.exec(text)?.[0].length
  if (source === undefined || text.includes('\n')) {
    return undefined
  }
  // Index searches, not a regex: a backtracking match is quadratic in a long line of tool text.
  const content = text.indexOf('] Binary content (', source + 1)
  const saved = content === -1 ? -1 : text.indexOf(') saved to ', content)
  const path = saved === -1 ? '' : text.slice(saved + ') saved to '.length)
  return path || undefined
}

function namedFile(part: unknown): string[] {
  const text =
    typeof part === 'object' && part !== null && 'text' in part && typeof part.text === 'string'
      ? part.text.trim()
      : ''
  const link = FILE_LINK.exec(text)?.[1]
  const path = link ? nativeChatOutputFileLinkPath(link) : savedFilePath(text)
  return path ? [path] : []
}

/** Files a Claude tool returned. Only an MCP tool's lines name files Claude saved; another tool may print one. */
export function claudeToolOutputFiles(
  tool: ClaudeToolUse,
  result: ClaudeToolResult,
  storesImages: boolean
): NativeChatOutputFiles {
  if (!Array.isArray(result.content) || nativeChatToolImageReadPath(tool) !== null) {
    return {}
  }
  const saved = tool.name.startsWith('mcp__') ? result.content.flatMap(namedFile) : []
  const stored = storesImages ? storeToolOutputFiles(result.content) : {}
  return nativeChatOutputFiles([
    ...saved,
    ...(stored.outputImagePaths ?? []),
    ...(stored.outputMediaPaths ?? [])
  ])
}
