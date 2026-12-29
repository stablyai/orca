import { syncDirectory } from '../../../filesystem/durable-file-write'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, mkdir, open, type FileHandle } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { CHAT_MOVE_LIMIT, type ChatMoveFile } from '#shared/rpc-contract/chat-move-params'
import {
  sanitizeAgentSessionAttachmentName,
  AGENT_SESSION_ATTACHMENTS_DIR_NAME
} from '#shared/agent-session/agent-session-attachments'
import { isNativeChatVisualFileName } from '#shared/native-chat/visuals/native-chat-visual-directive'
import { isLocalNativeChatVisualImagePath } from '#shared/native-chat/visuals/native-chat-visual-images'
import { readFileHandleBytes } from '../../../filesystem/local-file-io/local-regular-file-read'
import {
  agentSessionAttachmentStoreRoot,
  isAgentSessionAttachmentUploadId
} from '../../agent-session-attachments/agent-session-attachment-references'
import { writeContent } from '../../agent-session-attachments/agent-session-attachment-folder-ownership'
import {
  nativeChatScratchFolderName,
  nativeChatScratchRootFor
} from '../../conversation-files/native-chat-scratch-folder'
import { NATIVE_CHAT_VISUAL_OPEN_FLAGS } from '../../conversation-files/native-chat-visual-file-read'
import {
  readMoveFile,
  visitChatVisuals
} from '../../conversation-files/native-chat-scratch-folder-copy'
import type { MovePaths, MoveReferences } from './chat-move-paths'

const safeName = (name: string) => sanitizeAgentSessionAttachmentName(name) === name
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const Entry = lazyZodSchema(() =>
  z.strictObject({
    uploadId: z.string().refine(isAgentSessionAttachmentUploadId).optional(),
    name: z.string(),
    size: z.number().int().min(0).max(CHAT_MOVE_LIMIT),
    sha256: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional()
  })
)
type Entry = z.infer<typeof Entry>
const Manifest = lazyZodSchema(() =>
  z.strictObject({
    root: z.string().endsWith(AGENT_SESSION_ATTACHMENTS_DIR_NAME),
    windows: z.boolean(),
    rows: z.strictObject({ byteLength: z.number().int().positive(), sha256: z.string() }),
    entries: z.array(Entry)
  })
)

export type IncomingAssets = {
  paths: MovePaths
  rows: { byteLength: number; sha256: string }
  files: { path: string; offset: number; entry: Entry; version?: bigint }[]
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

async function hashFile(path: string) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk)
  }
  return hash.digest('hex')
}

/** Raw bytes follow the journal. The final length locates the index before any path is rewritten. */
export async function appendAssets(
  state: string,
  sessionId: string,
  path: string,
  rows: IncomingAssets['rows'],
  refs: MoveReferences
) {
  const root = agentSessionAttachmentStoreRoot(state)
  const entries: Entry[] = []
  let byteLength = rows.byteLength
  const output = await open(path, 'a')
  const append = async (bytes: Buffer) => {
    byteLength += bytes.length
    if (byteLength > CHAT_MOVE_LIMIT) {
      throw new Error('chat_move_too_large')
    }
    await output.writeFile(bytes)
  }
  const add = async (name: string, bytes: Buffer | null, uploadId?: string) => {
    if (bytes) {
      await append(bytes)
    }
    entries.push({
      uploadId,
      name,
      size: bytes?.length ?? 0,
      sha256: bytes ? digest(bytes) : undefined
    })
  }
  try {
    for (const [id, names] of refs.uploads) {
      for (const name of names) {
        const bytes = refs.unclaimed?.has(id)
          ? null
          : await readMoveFile(join(root, id), [name], CHAT_MOVE_LIMIT - byteLength)
        if (bytes !== undefined) {
          await add(name, bytes, id)
        }
      }
    }
    await visitChatVisuals(state, sessionId, refs.visuals, add)
    const index = Buffer.from(
      JSON.stringify({ root, windows: process.platform === 'win32', rows, entries })
    )
    const length = Buffer.alloc(4)
    length.writeUInt32LE(index.length)
    await append(index)
    await append(length)
    await output.sync()
  } finally {
    await output.close()
  }
  return { byteLength, sha256: await hashFile(path) }
}

async function publish(input: FileHandle, path: string, offset: number, entry: Entry) {
  const bytes = await readFileHandleBytes(input, offset, entry.size)
  check(bytes.length === entry.size && digest(bytes) === entry.sha256)
  await writeContent(dirname(path), path, bytes, true)
  check((await lstat(path)).isFile())
  const file = await open(path, process.platform === 'win32' ? 'r+' : NATIVE_CHAT_VISUAL_OPEN_FLAGS)
  try {
    const stat = await file.stat()
    check(stat.isFile() && stat.nlink === 1 && stat.size === entry.size)
    check(digest(await readFileHandleBytes(file, 0, stat.size)) === entry.sha256)
    await file.sync()
    return (await file.stat({ bigint: true })).ctimeNs
  } finally {
    await file.close()
  }
}

export async function receiveAssets(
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
    const { root, windows, rows, entries } = Manifest.parse(
      JSON.parse((await readFileHandleBytes(input, end - size, size)).toString())
    )
    const names = new Map<string, string[]>()
    const files: IncomingAssets['files'] = []
    let offset = rows.byteLength
    for (const entry of entries) {
      const { uploadId, name, sha256 } = entry
      const parts = name.split('/')
      check(parts.every(safeName))
      if (uploadId) {
        check(parts.length === 1)
        const list = names.get(uploadId) ?? []
        list.push(name)
        names.set(uploadId, list)
        if (!sha256) {
          check(!entry.size)
          continue
        }
      } else {
        check(
          sha256 && (isNativeChatVisualFileName(name) || isLocalNativeChatVisualImagePath(name))
        )
      }
      const folder = uploadId
        ? agentSessionAttachmentStoreRoot(state)
        : nativeChatScratchRootFor(state)
      const owner = uploadId ?? nativeChatScratchFolderName(id)
      files.push({ path: join(folder, owner, name), offset, entry })
      offset += entry.size
    }
    check(offset === end - size)
    for (const list of names.values()) {
      list.sort((a, b) => b.length - a.length)
    }
    const directories = new Set<string>()
    for (const item of files) {
      let dir = state
      for (const part of relative(state, dirname(item.path)).split(sep)) {
        dir = join(dir, part)
        await directory(dir)
        directories.add(dir)
      }
      item.version = await publish(input, item.path, item.offset, item.entry)
    }
    for (const dir of [...directories].toReversed()) {
      await syncDirectory(dir)
    }
    if (directories.size) {
      await syncDirectory(state)
    }
    return { rows, paths: { root, windows, names }, files }
  } catch (cause) {
    throw new Error('chat_move_invalid_file', { cause })
  } finally {
    await input.close()
  }
}
