import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, open, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { CHAT_MOVE_CHUNK, ChatMoveFile } from '#shared/rpc-contract/chat-move-params'
import { stagedChunkIsRetry } from '../../../persistence/migrating-orcad-catalog/blob-transfer/orcad-migration-staged-file'
import type { JournalSqlDatabase } from '../database/journal-sql-database'
import type { JournalSqlOwner } from '../journal-sql-owner'
import type { JournalForkInstall, JournalForkStageBegin } from './journal-fork-stages'
import type { MovedChatSource } from './chat-move-rows'

export type MovedChat = Pick<MovedChatSource, 'file' | 'movedFrom'>

const directory = (root: string) => join(root, 'chat-moves')
export function chatMovePath(root: string, file: Pick<ChatMoveFile, 'id'>, side: 'in' | 'out') {
  return join(directory(root), `${side}-${ChatMoveFile.shape.id.parse(file.id)}`)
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

/** Either side's end of a transfer, however it went. */
export async function discardChatFile(root: string, file: ChatMoveFile): Promise<void> {
  await removeTransfer(chatMovePath(root, file, 'in'))
  await removeTransfer(chatMovePath(root, file, 'out'))
}

export async function packChat(
  database: JournalSqlDatabase,
  sessionId: string,
  installationId: string
) {
  const id = randomUUID()
  const path = chatMovePath(database.stateDirectory, { id }, 'out')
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
  const path = chatMovePath(root, file, 'out')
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

const writing = new Set<string>()
/** A refused piece ends the transfer: its file goes, and the sender starts again. */
export async function stageChatChunk(
  root: string,
  file: ChatMoveFile,
  offset: number,
  data: string
) {
  const path = chatMovePath(root, file, 'in')
  if (writing.has(path)) {
    throw new Error('chat_move_busy')
  }
  writing.add(path)
  try {
    if (offset === 0) {
      await openTransfer(root, path)
    }
    lastUsed.set(path, Date.now())
    return { size: await appendChunk(path, file, offset, Buffer.from(data, 'base64')) }
  } catch (error) {
    await removeTransfer(path)
    throw error
  } finally {
    writing.delete(path)
  }
}

async function appendChunk(path: string, file: ChatMoveFile, offset: number, bytes: Buffer) {
  const output = await open(path, offset === 0 ? 'a+' : 'r+', 0o600)
  try {
    const { size } = await output.stat()
    const { byteLength } = file
    const retry = stagedChunkIsRetry({ channel: 'chat', path, offset, bytes, byteLength }, size)
    if (retry) {
      const existing = Buffer.alloc(bytes.length)
      const { bytesRead } = await output.read(existing, 0, bytes.length, offset)
      if (bytesRead !== bytes.length || !existing.equals(bytes)) {
        throw new Error('chat_move_retry_mismatch')
      }
    } else {
      const { bytesWritten } = await output.write(bytes, 0, bytes.length, offset)
      if (bytesWritten !== bytes.length) {
        throw new Error('chat_move_write_incomplete')
      }
      await output.sync()
    }
    const staged = retry ? size : size + bytes.length
    if (staged === byteLength) {
      const digest = createHash('sha256')
      for await (const part of createReadStream(path)) {
        digest.update(part)
      }
      if (digest.digest('hex') !== file.sha256) {
        throw new Error('chat_move_damaged')
      }
    }
    return staged
  } finally {
    await output.close()
  }
}

/** The writer reads the file itself; only the row count comes back. */
export async function stageMovedChat(
  writer: Pick<JournalSqlOwner, 'maintain'>,
  begin: JournalForkStageBegin
): Promise<JournalForkInstall> {
  const begun = await writer.maintain({ kind: 'fork-stage-begin', input: begin })
  if (!begun || typeof begun !== 'object' || !('token' in begun)) {
    throw new Error('chat writer returned no stage owner')
  }
  const { token } = begun
  try {
    for (let ordinal = 0; ;) {
      const page = await writer.maintain({ kind: 'fork-stage-page', token, ordinal, items: [] })
      if (!page || typeof page !== 'object' || !('accepted' in page)) {
        throw new Error('chat writer returned no page acknowledgement')
      }
      ordinal += page.accepted
      if (page.ended) {
        return { move: true, token, count: ordinal, lastItemId: page.ended.lastItemId }
      }
    }
  } catch (error) {
    await writer.maintain({ kind: 'fork-abort', token }).catch(() => undefined)
    throw error
  }
}
