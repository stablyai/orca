import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, mkdir, open, readdir, readFile, rm, utimes } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { CHAT_MOVE_LIMIT, type ChatMoveFile } from '#shared/rpc-contract/chat-move/chat-move-params'
import { isENOENT } from '../../../filesystem/local-file-io/filesystem-path-containment'
import { readFileHandleBytes } from '../../../filesystem/local-file-io/local-regular-file-read'
import { agentSessionAttachmentStoreRoot } from '../../agent-session-attachments/agent-session-attachment-references'
import { writeContent } from '../../agent-session-attachments/agent-session-attachment-folder-ownership'
import {
  nativeChatScratchFolderFor,
  nativeChatScratchFolderName,
  nativeChatScratchRootFor
} from '../../conversation-files/native-chat-scratch-folder'
import { NATIVE_CHAT_VISUAL_OPEN_FLAGS } from '../../conversation-files/native-chat-visual-file-read'
import { copyNativeChatScratchFolder } from '../../conversation-files/native-chat-scratch-folder-copy'
import { check, fits, readMoveManifest, type Entry } from './chat-move-manifest'
import { movedUploadIds, type MovePaths, type MoveReferences } from './chat-move-paths'

export type IncomingAssets = {
  paths: MovePaths
  rowBytes: number
  files: { path: string; uploadId?: string; size: number }[]
}

async function directory(path: string) {
  await mkdir(path, { mode: 0o700 }).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== 'EEXIST') {
      throw e
    }
  })
  check((await lstat(path)).isDirectory())
}

/** Whether these bytes can lie here without replacing anything. */
async function isFreeOrSame(path: string, bytes: Buffer) {
  try {
    return (
      (await lstat(dirname(path))).isDirectory() &&
      (await lstat(path)).isFile() &&
      (await readFile(path)).equals(bytes)
    )
  } catch (error) {
    return isENOENT(error)
  }
}

async function hashFile(path: string) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk)
  }
  return hash.digest('hex')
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
  const append = async (bytes: Buffer) => {
    byteLength += bytes.length
    if (byteLength > CHAT_MOVE_LIMIT) {
      throw new Error('chat_move_too_large')
    }
    await output.writeFile(bytes)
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
        for await (const chunk of input.createReadStream()) {
          await append(chunk)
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
export const receiveAssets = (state: string, ...rest: [string, string, ChatMoveFile, string?]) =>
  runKeyedSerializedOperation(arriving, agentSessionAttachmentStoreRoot(state), () =>
    receive(state, ...rest)
  )

async function receive(
  state: string,
  id: string,
  path: string,
  file: ChatMoveFile,
  botMove?: string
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
    const index = (await readFileHandleBytes(input, end - size, size)).toString()
    const { root, windows, rowBytes, names, places } = readMoveManifest(index, end - size)
    const uploads = agentSessionAttachmentStoreRoot(state)
    const visuals = join(nativeChatScratchRootFor(state), nativeChatScratchFolderName(id))
    // An agent may have changed its copy. The one here stays, for whoever else shows it.
    const ids = botMove ? movedUploadIds(botMove, names.keys()) : new Map<string, string>()
    for (const { uploadId, name, size, offset } of places) {
      if (uploadId && !ids.has(uploadId)) {
        const bytes = await readFileHandleBytes(input, offset, size)
        if (!(await isFreeOrSame(join(uploads, uploadId, name), bytes))) {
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
      const bytes = await readFileHandleBytes(input, offset, size)
      await writeContent(folder, path, bytes)
      check((await lstat(path)).isFile())
      const here = await readFile(path)
      // A bot's chats share their files, so what an agent changed since an earlier one came is this one's too.
      const ours = here.equals(bytes) || (botMove !== undefined && uploadId !== undefined)
      // Names that differ only in case are one file on some computers; the first one stays.
      if (uploadId) {
        // Counts as new again, so the clean-up leaves it alone until the chat holds it.
        await utimes(folder, new Date(), new Date())
      }
      if (ours) {
        files.push({ path, uploadId, size: here.length })
      }
    }
    return { rowBytes, paths: { root, windows, names, ids }, files }
  } catch (cause) {
    throw new Error('chat_move_invalid_file', { cause })
  } finally {
    await input.close()
  }
}
