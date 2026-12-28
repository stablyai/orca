import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  removeFolderContextFile,
  writeFolderContextFile
} from '../../../acp/launch/acp-folder-context-file'

// Verified in zai-org/ZCode `NodeContextSourceAdapter`: DEFAULT_MAX_BYTES = 100 * 1024.
// ZCode silently truncates AGENTS.md past 100 KB, so fail closed before starting a chat.
export const ZCODE_INSTRUCTIONS_FILE_MAX_BYTES = 100 * 1024

const NOT_WRITTEN =
  "Orca couldn't write this chat's instructions into the folder's AGENTS.md, which is where ZCode reads them, so it did not start without them."

export async function writeZcodeInstructions(cwd: string, text: string): Promise<void> {
  const written = await writeFolderContextFile(cwd, 'AGENTS.md', 'ZCode', text)
  if (!written) {
    throw new Error(NOT_WRITTEN)
  }
  const info = await stat(join(cwd, 'AGENTS.md')).catch(() => null)
  if (info && info.size > ZCODE_INSTRUCTIONS_FILE_MAX_BYTES) {
    throw new Error(
      `ZCode reads only the first ${ZCODE_INSTRUCTIONS_FILE_MAX_BYTES / 1024} KB of AGENTS.md, and the one in ${cwd} is ${Math.ceil(info.size / 1024)} KB, so this chat's instructions would be cut off. Shorten that file; the chat did not start without them.`
    )
  }
}

export async function clearZcodeInstructions(cwd: string): Promise<void> {
  await removeFolderContextFile(cwd, 'AGENTS.md', 'ZCode').catch(() => {})
}
