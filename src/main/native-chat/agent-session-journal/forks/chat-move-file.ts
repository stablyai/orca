import { randomUUID } from 'node:crypto'
import { mkdir, open, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { CHAT_MOVE_CHUNK, ChatMoveFile } from '#shared/rpc-contract/chat-move/chat-move-params'
import type { JournalSqlDatabase } from '../database/journal-sql-database'

const directory = (root: string) => join(root, 'chat-moves')
function chatMovePath(root: string, file: Pick<ChatMoveFile, 'id'>) {
  return join(directory(root), `out-${ChatMoveFile.shape.id.parse(file.id)}`)
}

// One process owns a state directory, so a file missing here belongs to a process that is gone.
const transfers = new Map<string, { users: number; usedAt: number; removing?: true }>()
// A transfer unused this long lost its other side.
const STALE_TRANSFER_MS = 60 * 60 * 1000

/** Holds the file from before its first open until after its last close, so no cleanup takes it. */
async function holdTransfer<T>(path: string, run: () => Promise<T>): Promise<T> {
  const transfer = transfers.get(path) ?? { users: 0, usedAt: 0 }
  if (transfer.removing) {
    throw new Error('chat_move_removed')
  }
  transfers.set(path, transfer)
  transfer.users++
  try {
    return await run()
  } finally {
    transfer.users--
    transfer.usedAt = Date.now()
  }
}

async function removeUnusedTransfers(root: string): Promise<void> {
  const folder = directory(root)
  await mkdir(folder, { recursive: true, mode: 0o700 })
  const files = (await readdir(folder)).map((name) => join(folder, name))
  for (const path of new Set([...transfers.keys(), ...files])) {
    const transfer = transfers.get(path)
    if (
      !transfer?.users &&
      !transfer?.removing &&
      Date.now() - (transfer?.usedAt ?? 0) > STALE_TRANSFER_MS
    ) {
      await removeTransfer(path)
    }
  }
}

async function removeTransfer(path: string): Promise<void> {
  transfers.set(path, { users: 0, usedAt: 0, removing: true })
  try {
    await rm(path, { force: true })
  } finally {
    transfers.delete(path)
  }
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
  return holdTransfer(path, async () => {
    try {
      await removeUnusedTransfers(database.stateDirectory)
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
  })
}

export async function readChatChunk(root: string, file: ChatMoveFile, offset: number) {
  const path = chatMovePath(root, file)
  return holdTransfer(path, async () => {
    const input = await open(path, 'r')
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
  })
}
