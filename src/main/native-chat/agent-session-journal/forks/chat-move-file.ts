import { randomUUID } from 'node:crypto'
import { mkdir, open, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { CHAT_MOVE_CHUNK, ChatMoveFile } from '#shared/rpc-contract/chat-move-params'
import type { JournalSqlDatabase } from '../database/journal-sql-database'

const directory = (root: string) => join(root, 'chat-moves')
function chatMovePath(root: string, file: Pick<ChatMoveFile, 'id'>) {
  return join(directory(root), `out-${ChatMoveFile.shape.id.parse(file.id)}`)
}

// One process owns a state directory, so a file missing here belongs to a process that is gone.
const lastUsed = new Map<string, number>()
// A transfer untouched this long lost its other side.
const STALE_TRANSFER_MS = 60 * 60 * 1000

async function openTransfer(root: string, path: string): Promise<void> {
  lastUsed.set(path, Date.now())
  const folder = directory(root)
  await mkdir(folder, { recursive: true, mode: 0o700 })
  for (const name of await readdir(folder)) {
    const left = join(folder, name)
    if (Date.now() - (lastUsed.get(left) ?? 0) > STALE_TRANSFER_MS) {
      await removeTransfer(left)
    }
  }
}

async function removeTransfer(path: string): Promise<void> {
  lastUsed.delete(path)
  await rm(path, { force: true })
}

/** The end of a transfer, however it went. */
export async function discardChatFile(root: string, file: ChatMoveFile): Promise<void> {
  await removeTransfer(chatMovePath(root, file))
}

export async function packChat(
  database: JournalSqlDatabase,
  sessionId: string,
  installationId: string
) {
  const id = randomUUID()
  const path = chatMovePath(database.stateDirectory, { id })
  await openTransfer(database.stateDirectory, path)
  try {
    const copy = await database.prepareForkCopy({
      source: { capability: 'move', sessionId, installationId, path }
    })
    try {
      for (;;) {
        const step = await copy.next()
        if (step.kind === 'complete') {
          return { file: { id, ...step.file! }, installationId, ...copy.position! }
        }
      }
    } finally {
      await copy.close()
    }
  } catch (error) {
    await removeTransfer(path)
    throw error
  }
}

export async function readChatChunk(root: string, file: ChatMoveFile, offset: number) {
  const path = chatMovePath(root, file)
  const input = await open(path, 'r')
  lastUsed.set(path, Date.now())
  try {
    const bytes = Buffer.alloc(Math.min(CHAT_MOVE_CHUNK, file.byteLength - offset))
    if (
      !bytes.length ||
      (await input.read(bytes, 0, bytes.length, offset)).bytesRead !== bytes.length
    ) {
      throw new Error('chat_move_short')
    }
    return { data: bytes.toString('base64') }
  } finally {
    await input.close()
  }
}
