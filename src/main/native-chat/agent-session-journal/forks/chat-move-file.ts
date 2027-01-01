import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { constants, copyFile, mkdir, open, readdir, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { CHAT_MOVE_CHUNK, ChatMoveFile } from '#shared/rpc-contract/chat-move/chat-move-params'
import type { JournalSqlDatabase } from '../database/journal-sql-database'
import type { JournalSqlOwner } from '../journal-sql-owner'
import type { ReceivedChat } from './chat-move-file-check'
import type { JournalForkInstall, JournalForkStageBegin } from './journal-fork-stages'
import type { MovedChatSource } from './chat-move-rows'

export type MovedChat = Pick<MovedChatSource, 'file' | 'movedFrom' | 'localCopy'>

const directory = (root: string) => join(root, 'chat-moves')
export function chatMovePath(root: string, file: Pick<ChatMoveFile, 'id'>, side: 'in' | 'out') {
  return join(directory(root), `${side}-${ChatMoveFile.shape.id.parse(file.id)}`)
}

// One process owns a state directory, so a file missing here belongs to a process that is gone.
const transfers = new Map<string, { users: number; usedAt: number; removing?: true }>()
// A transfer unused this long lost its other side.
const STALE_TRANSFER_MS = 60 * 60 * 1000

/** Holds the file from before its first open until after its last close, so no cleanup takes it. */
export async function holdTransfer<T>(path: string, run: () => Promise<T>): Promise<T> {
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
    if (!transfer.users && transfer.removing) {
      await removeTransfer(path)
    }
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

/** Either side's end of a transfer, however it went. */
export async function discardChatFile(root: string, file: Pick<ChatMoveFile, 'id'>): Promise<void> {
  for (const side of ['in', 'out'] as const) {
    const path = chatMovePath(root, file, side)
    const active = transfers.get(path)
    if (active?.users) {
      active.removing = true
    } else if (!active?.removing) {
      await removeTransfer(path)
    }
  }
}

export async function packChat(
  database: JournalSqlDatabase,
  sessionId: string,
  installationId: string,
  signal?: AbortSignal
) {
  const id = randomUUID()
  const path = chatMovePath(database.stateDirectory, { id }, 'out')
  return holdTransfer(path, async () => {
    try {
      await removeUnusedTransfers(database.stateDirectory)
      signal?.throwIfAborted()
      const copy = await database.prepareForkCopy(
        {
          source: { capability: 'move', sessionId, installationId, path }
        },
        signal
      )
      try {
        for (;;) {
          signal?.throwIfAborted()
          const step = await copy.next()
          signal?.throwIfAborted()
          if (step.kind === 'complete') {
            const { appendAssets } = await import('./chat-move-assets')
            const file = await appendAssets(
              database.stateDirectory,
              sessionId,
              path,
              id,
              step.file!.byteLength,
              step.refs!
            )
            return { file: { id, ...file }, installationId, ...copy.position! }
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
  const path = chatMovePath(root, file, 'out')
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

/** A refused piece ends the transfer: its file goes, and the sender starts again. */
export async function stageChatChunk(
  root: string,
  file: ChatMoveFile,
  offset: number,
  data: string
) {
  const path = chatMovePath(root, file, 'in')
  if (transfers.get(path)?.users) {
    throw new Error('chat_move_busy')
  }
  return holdTransfer(path, async () => {
    try {
      if (offset === 0) {
        await removeUnusedTransfers(root)
      }
      return { size: await appendChunk(path, file, offset, Buffer.from(data, 'base64')) }
    } catch (error) {
      await removeTransfer(path)
      throw error
    }
  })
}

/** Holds the received file through the import, whose end is the transfer's end. */
export function importChatFile<T>(root: string, file: ChatMoveFile, run: () => Promise<T>) {
  const path = chatMovePath(root, file, 'in')
  return holdTransfer(path, () => run().finally(() => removeTransfer(path)))
}

// One folder per bot move, apart from the transfers, whose clean-up takes every file a restart left.
const keptFolder = (root: string, botMove: string) =>
  join(root, 'chat-arrivals', ChatMoveFile.shape.id.parse(botMove))
const keptPath = (root: string, botMove: string, { id }: Pick<ChatMoveFile, 'id'>) =>
  join(keptFolder(root, botMove), ChatMoveFile.shape.id.parse(id))

/** Keeps a received chat that can be installed until it is, also through a restart. */
export async function keepChatFile(
  database: Pick<JournalSqlDatabase, 'stateDirectory' | 'checkReceivedChat'>,
  botMove: string,
  chat: Omit<ReceivedChat, 'path'>
): Promise<void> {
  const root = database.stateDirectory
  const path = chatMovePath(root, chat.file, 'in')
  await holdTransfer(path, async () => {
    await database.checkReceivedChat({ ...chat, path })
    await mkdir(keptFolder(root, botMove), { recursive: true, mode: 0o700 })
    await rename(path, keptPath(root, botMove, chat.file))
  })
}

/** Lends an import a copy, so a failed one can be tried again. */
export async function lendKeptChatFile(root: string, botMove: string, file: ChatMoveFile) {
  const path = chatMovePath(root, file, 'in')
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  await holdTransfer(path, () =>
    copyFile(keptPath(root, botMove, file), path, constants.COPYFILE_FICLONE)
  )
}

/** Removes every file of this bot move but those of `chats`, also one a stop left unnamed. */
export async function dropOtherChatFiles(
  root: string,
  botMove: string,
  chats: readonly { file: ChatMoveFile }[]
): Promise<void> {
  const folder = keptFolder(root, botMove)
  const wanted = new Set(chats.map(({ file }) => file.id))
  if (wanted.size === 0) {
    return rm(folder, { recursive: true, force: true })
  }
  for (const name of await readdir(folder).catch(() => [])) {
    if (!wanted.has(name)) {
      await rm(join(folder, name), { force: true })
    }
  }
}

async function appendChunk(path: string, file: ChatMoveFile, offset: number, bytes: Buffer) {
  const output = await open(path, offset === 0 ? 'a+' : 'r+', 0o600)
  try {
    const { size } = await output.stat()
    const { byteLength } = file
    const end = offset + bytes.length
    const retry = end <= size
    if ((!retry && offset !== size) || end > byteLength) {
      throw new Error('chat_move_offset_invalid')
    }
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
