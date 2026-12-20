import {
  nativeChatOutputFileLinkPath,
  nativeChatOutputFiles,
  type NativeChatOutputFiles
} from '../../../../shared/native-chat/media/native-chat-output-files'
import { nativeChatToolImageReadPath } from '../../../../shared/native-chat/tools/native-chat-tool-viewed-images'
import { storeToolOutputFiles } from '../../../native-chat/agent-session-attachments/tool-output-files'
import type { ClaudeToolResult, ClaudeToolUse } from './claude-structured-item-translation'

// Claude saves an MCP tool's audio and blobs to disk and puts one of these lines in their place.
const SAVED_FILE =
  /^\[(?:Audio|Resource) from [^\n]+\] Binary content \([^\n]*?\) saved to ([^\n]+)$/
const FILE_LINK = /^\[Resource link: [^\n]*\] (file:\S+)/i

function namedFile(part: unknown): string[] {
  const text =
    typeof part === 'object' && part !== null && 'text' in part && typeof part.text === 'string'
      ? part.text.trim()
      : ''
  const link = FILE_LINK.exec(text)?.[1]
  const path = link ? nativeChatOutputFileLinkPath(link) : SAVED_FILE.exec(text)?.[1]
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
