import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  nativeChatInstructionSnapshotRootFor,
  nativeChatScratchFolderName
} from '../../native-chat/conversation-files/native-chat-scratch-folder'

// Replace the whole file so an agent never reads a partial write.
export async function replaceAcpInstructionsFile(path: string, content: string): Promise<void> {
  const staged = `${path}.${randomUUID()}`
  await writeFile(staged, content, { mode: 0o600 })
  await rename(staged, path)
}

export async function readOrWriteAcpInstructionsSnapshot(
  dataDirectory: string,
  sessionId: string,
  text: string,
  reopening: boolean
): Promise<string> {
  const folder = join(
    nativeChatInstructionSnapshotRootFor(dataDirectory),
    nativeChatScratchFolderName(sessionId)
  )
  const path = join(folder, 'instructions.md')
  if (reopening) {
    const saved = await readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) =>
      error.code === 'ENOENT' ? null : Promise.reject(error)
    )
    if (saved !== null) {
      return saved
    }
  }
  await mkdir(folder, { recursive: true, mode: 0o700 })
  await replaceAcpInstructionsFile(path, text)
  return text
}
