import { constants } from 'node:fs'
import { lstat, open, readdir } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import {
  CONVERSATION_TRANSFER_CHUNK_MAX_BYTES,
  CONVERSATION_TRANSFER_FILE_NAME,
  CONVERSATION_TRANSFER_MAX_BYTES,
  CONVERSATION_TRANSFER_MAX_FILES,
  type ConversationExport,
  type ConversationTransferAgent,
  type ConversationTransferFile
} from '#shared/ai-vault/contracts/ai-vault-conversation-transfer'

const MAX_OPEN_EXPORTS = 8
type OpenExport = { files: (ConversationTransferFile & { path: string })[] }
const openExports = new Map<string, OpenExport>()

// lstat: a link planted in a session folder must not export a file from elsewhere.
async function isRealDirectory(path: string): Promise<boolean> {
  return (await lstat(path).catch(() => null))?.isDirectory() === true
}

async function listFiles(agent: ConversationTransferAgent, transcriptPath: string) {
  const transcript = await lstat(transcriptPath)
  if (!transcript.isFile() || transcript.size === 0 || !transcriptPath.endsWith('.jsonl')) {
    throw new Error('This chat has no saved conversation to copy.')
  }
  const files = [{ name: '', size: transcript.size, path: transcriptPath }]
  const sessionDir = transcriptPath.slice(0, -'.jsonl'.length)
  if (agent === 'claude' && (await isRealDirectory(sessionDir))) {
    for (const folder of ['tool-results', 'subagents']) {
      const directory = join(sessionDir, folder)
      if (!(await isRealDirectory(directory))) {
        continue
      }
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        const name = `${folder}/${entry.name}`
        if (!entry.isFile() || !CONVERSATION_TRANSFER_FILE_NAME.test(name)) {
          continue
        }
        const path = join(directory, entry.name)
        files.push({ name, size: (await lstat(path)).size, path })
      }
    }
  }
  if (
    files.length > CONVERSATION_TRANSFER_MAX_FILES ||
    files.reduce((total, file) => total + file.size, 0) > CONVERSATION_TRANSFER_MAX_BYTES
  ) {
    throw new Error('This conversation is too large to copy.')
  }
  return files
}

/** Fixes what a copy will carry; later reads name a file by index, never by path. */
export async function openConversationExport(
  agent: ConversationTransferAgent,
  providerSessionId: string,
  transcriptPath: string
): Promise<ConversationExport> {
  const files = await listFiles(agent, transcriptPath)
  if (openExports.size >= MAX_OPEN_EXPORTS) {
    openExports.delete(openExports.keys().next().value!)
  }
  const exportId = randomUUID()
  openExports.set(exportId, { files })
  return {
    exportId,
    agent,
    providerSessionId,
    files: files.map(({ name, size }) => ({ name, size }))
  }
}

export async function readConversationExport(
  exportId: string,
  fileIndex: number,
  offset: number
): Promise<{ bytesBase64: string }> {
  const file = openExports.get(exportId)?.files[fileIndex]
  if (!file) {
    throw new Error('This copy expired. Start it again.')
  }
  const handle = await open(file.path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    // Stop at the size listed: a transcript still being appended keeps the same prefix.
    const length = Math.max(0, Math.min(CONVERSATION_TRANSFER_CHUNK_MAX_BYTES, file.size - offset))
    const buffer = Buffer.alloc(length)
    const { bytesRead } = await handle.read(buffer, 0, length, offset)
    return { bytesBase64: buffer.subarray(0, bytesRead).toString('base64') }
  } finally {
    await handle.close()
  }
}
