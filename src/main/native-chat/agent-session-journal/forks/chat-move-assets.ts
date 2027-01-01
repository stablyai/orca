import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, open, readdir, rm, utimes, type FileHandle } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'
import { z } from 'zod'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { CHAT_MOVE_LIMIT, type ChatMoveFile } from '#shared/rpc-contract/chat-move/chat-move-params'
import {
  sanitizeAgentSessionAttachmentName,
  AGENT_SESSION_ATTACHMENTS_DIR_NAME
} from '#shared/agent-session/agent-session-attachments'
import { isNativeChatVisualFileName } from '#shared/native-chat/visuals/native-chat-visual-directive'
import { isLocalNativeChatVisualImagePath } from '#shared/native-chat/visuals/native-chat-visual-image-source'
import { isENOENT } from '../../../filesystem/local-file-io/filesystem-path-containment'
import { readFileHandleBytes } from '../../../filesystem/local-file-io/local-regular-file-read'
import {
  agentSessionAttachmentStoreRoot,
  isAgentSessionAttachmentUploadId
} from '../../agent-session-attachments/agent-session-attachment-references'
import { writeContent } from '../../agent-session-attachments/agent-session-attachment-folder-ownership'
import {
  nativeChatScratchFolderFor,
  nativeChatScratchFolderName,
  nativeChatScratchRootFor
} from '../../conversation-files/native-chat-scratch-folder'
import { NATIVE_CHAT_VISUAL_OPEN_FLAGS } from '../../conversation-files/native-chat-visual-file-read'
import { copyNativeChatScratchFolder } from '../../conversation-files/native-chat-scratch-folder-copy'
import type { MovePaths, MoveReferences } from './chat-move-paths'

const safeName = (name: string) => sanitizeAgentSessionAttachmentName(name) === name
const Entry = lazyZodSchema(() =>
  z.strictObject({
    uploadId: z.string().refine(isAgentSessionAttachmentUploadId).optional(),
    name: z.string(),
    size: z.number().int().min(0).max(CHAT_MOVE_LIMIT)
  })
)
type Entry = z.infer<typeof Entry>
const Manifest = lazyZodSchema(() =>
  z.strictObject({
    root: z.string().endsWith(AGENT_SESSION_ATTACHMENTS_DIR_NAME),
    windows: z.boolean(),
    rowBytes: z.number().int().positive(),
    entries: z.array(Entry)
  })
)

export type IncomingAssets = {
  paths: MovePaths
  rowBytes: number
  files: { path: string; uploadId?: string; size: number }[]
}

function check(value: unknown): asserts value {
  if (!value) {
    throw new Error('chat_move_invalid_file')
  }
}

async function directory(path: string) {
  await mkdir(path, { mode: 0o700 }).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== 'EEXIST') {
      throw e
    }
  })
  check((await lstat(path)).isDirectory())
}

/** Whether the bytes with this hash can lie here without replacing anything. */
async function isFreeOrSame(path: string, hash: () => Promise<string>) {
  try {
    return (
      (await lstat(dirname(path))).isDirectory() &&
      (await lstat(path)).isFile() &&
      (await hashFile(path)) === (await hash())
    )
  } catch (error) {
    return isENOENT(error)
  }
}

const PIECE = 256 * 1024
const SYNC_STEP = 8 * 1024 * 1024

/** One reused buffer: a large or a new one for every piece holds up the main thread. */
async function* pieces(file: FileHandle, from = 0, end = Infinity) {
  const buffer = Buffer.allocUnsafeSlow(PIECE)
  for (let at = from; at < end;) {
    const { bytesRead } = await file.read(buffer, 0, Math.min(PIECE, end - at), at)
    if (!bytesRead) {
      return
    }
    at += bytesRead
    yield buffer.subarray(0, bytesRead)
  }
}

/** Reaches the disk in steps: all of it at the end holds up every other chat's save. */
function steadyWriter(file: FileHandle) {
  let unsynced = 0
  return async (bytes: Buffer) => {
    await file.writeFile(bytes)
    unsynced += bytes.length
    if (unsynced >= SYNC_STEP) {
      await file.sync()
      unsynced = 0
    }
  }
}

async function hashPieces(file: FileHandle, from?: number, end?: number) {
  const hash = createHash('sha256')
  for await (const piece of pieces(file, from, end)) {
    hash.update(piece)
  }
  return hash.digest('hex')
}

async function hashFile(path: string) {
  const file = await open(path, 'r')
  return hashPieces(file).finally(() => file.close())
}

/** What the other computer can store. The rest is left out, as a fork leaves out what it can't copy. */
function fits(name: string, uploadId?: string) {
  const parts = name.split('/')
  return (
    parts.every(safeName) &&
    (uploadId
      ? parts.length === 1
      : isNativeChatVisualFileName(name) || isLocalNativeChatVisualImagePath(name))
  )
}

/** Nothing there, or nothing this person may read. */
function unreadable(error: NodeJS.ErrnoException) {
  if (['ENOENT', 'EACCES', 'EPERM'].includes(error.code ?? '')) {
    return null
  }
  throw error
}

async function openPlainFile(path: string) {
  return (await lstat(path)).isFile() ? open(path, NATIVE_CHAT_VISUAL_OPEN_FLAGS) : null
}

/** Raw bytes follow the journal. The final length locates the index before any path is rewritten. */
export async function appendAssets(
  state: string,
  sessionId: string,
  path: string,
  id: string,
  rowBytes: number,
  refs: MoveReferences
) {
  const root = agentSessionAttachmentStoreRoot(state)
  const entries: Entry[] = []
  let byteLength = rowBytes
  const output = await open(path, 'a')
  const write = steadyWriter(output)
  const append = async (bytes: Buffer) => {
    byteLength += bytes.length
    if (byteLength > CHAT_MOVE_LIMIT) {
      throw new Error('chat_move_too_large')
    }
    await write(bytes)
  }
  const addFolder = async (folder: string, uploadId?: string) => {
    const listed = await readdir(folder, { recursive: !uploadId }).catch(unreadable)
    for (const file of listed ?? []) {
      const name = file.replaceAll(sep, '/')
      const input = fits(name, uploadId)
        ? await openPlainFile(join(folder, file)).catch(unreadable)
        : null
      if (input) {
        const start = byteLength
        try {
          for await (const piece of pieces(input)) {
            await append(piece)
          }
        } finally {
          await input.close()
        }
        entries.push({ uploadId, name, size: byteLength - start })
      }
    }
  }
  // Swept like any folder without a chat if Orca stops here.
  const visuals = nativeChatScratchFolderFor(state, id)
  try {
    for (const uploadId of refs.uploads) {
      await addFolder(join(root, uploadId), uploadId)
    }
    await copyNativeChatScratchFolder(state, sessionId, id, refs.visuals, undefined, {
      visuals: Infinity,
      files: Infinity,
      bytes: Infinity
    })
    await addFolder(visuals)
    const windows = process.platform === 'win32'
    const index = Buffer.from(JSON.stringify({ root, windows, rowBytes, entries }))
    const length = Buffer.alloc(4)
    length.writeUInt32LE(index.length)
    await append(index)
    await append(length)
    await output.sync()
  } finally {
    await output.close()
    await rm(visuals, { recursive: true, force: true })
  }
  return { byteLength, sha256: await hashFile(path) }
}

const arriving = new Map<string, Promise<void>>()

/** One arrival at a time in a store: comparing with what lies there and writing belong together. */
export const receiveAssets = (state: string, ...rest: [string, string, ChatMoveFile]) =>
  runKeyedSerializedOperation(arriving, agentSessionAttachmentStoreRoot(state), () =>
    receive(state, ...rest)
  )

async function receive(
  state: string,
  id: string,
  path: string,
  file: ChatMoveFile
): Promise<IncomingAssets> {
  const input = await open(path, 'r')
  try {
    const end = file.byteLength - 4
    check(
      end > 0 &&
        (await input.stat()).size === file.byteLength &&
        (await hashFile(path)) === file.sha256
    )
    const size = (await readFileHandleBytes(input, end, 4)).readUInt32LE()
    check(size < end)
    const { root, windows, rowBytes, entries } = Manifest.parse(
      JSON.parse((await readFileHandleBytes(input, end - size, size)).toString())
    )
    const uploads = agentSessionAttachmentStoreRoot(state)
    const visuals = join(nativeChatScratchRootFor(state), nativeChatScratchFolderName(id))
    const names = new Map<string, string[]>()
    let offset = rowBytes
    const places = entries.map((entry) => {
      const { uploadId, name } = entry
      check(fits(name, uploadId))
      if (uploadId) {
        names.set(uploadId, [...(names.get(uploadId) ?? []), name])
      }
      const at = offset
      offset += entry.size
      return { ...entry, offset: at }
    })
    check(offset === end - size)
    for (const list of names.values()) {
      list.sort((a, b) => b.length - a.length)
    }
    // An agent may have changed its copy. The one here stays, for whoever else shows it.
    const ids = new Map<string, string>()
    for (const { uploadId, name, size, offset } of places) {
      if (uploadId && !ids.has(uploadId)) {
        const hash = () => hashPieces(input, offset, offset + size)
        if (!(await isFreeOrSame(join(uploads, uploadId, name), hash))) {
          ids.set(uploadId, randomUUID())
        }
      }
    }
    const files: IncomingAssets['files'] = []
    for (const { uploadId: sentId, name, size, offset } of places) {
      const uploadId = sentId && (ids.get(sentId) ?? sentId)
      const path = join(uploadId ? join(uploads, uploadId) : visuals, name)
      const folder = dirname(path)
      let dir = state
      for (const part of relative(state, folder).split(sep)) {
        dir = join(dir, part)
        await directory(dir)
      }
      await writeContent(folder, path, async (part) => {
        const write = steadyWriter(part)
        for await (const piece of pieces(input, offset, offset + size)) {
          await write(piece)
        }
        await part.sync()
      })
      check((await lstat(path)).isFile())
      const same = (await hashFile(path)) === (await hashPieces(input, offset, offset + size))
      // Names that differ only in case are one file on some computers; the first one stays.
      if (uploadId) {
        // Counts as new again, so the clean-up leaves it alone until the chat holds it.
        await utimes(folder, new Date(), new Date())
      }
      if (same) {
        files.push({ path, uploadId, size })
      }
    }
    return { rowBytes, paths: { root, windows, names, ids }, files }
  } catch (cause) {
    throw new Error('chat_move_invalid_file', { cause })
  } finally {
    await input.close()
  }
}
