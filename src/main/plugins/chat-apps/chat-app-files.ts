import { lstat, mkdir, mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { removeTree } from '#shared/file-write/windows-transient-lock-removal'
import type { ChatFile, ChatMessageAt } from '#shared/plugins/workers/plugin-chat-protocol'
import {
  InboundAttachmentError,
  resolveInboundAttachments
} from '../../external-conversations/connector-inbound-attachments'
import {
  FileTooLargeError,
  openLocalRegularFile,
  readLocalFileBounded
} from '../../filesystem/local-file-io/local-regular-file-read'
import type { PluginChatConnection } from '../workers/parent-process/plugin-worker-chat-connections'

/** Meanwhile it keeps a place that Telegram and Lark wait for as well. */
const LONGEST_WAIT_MS = 20_000

/** A message, and whether Orca may hand its files to the assistant. */
type Bringer = { at: ChatMessageAt; files?: ChatFile[]; noAccess?: true }

/** `lines`: what the assistant reads, for each message. `images`: the pictures it sees. */
export type ChatAppFiles = { lines: string[][]; images: string[]; notice: string | null }

/** Saves the files of these messages, as far as the plugin can bring them. */
export async function saveChatAppFiles(
  live: PluginChatConnection,
  messages: Bringer[],
  /** `folder`: where the plugin may write, one file at a time. */
  options: { folder: string; agent: string; ensureChat: () => Promise<unknown> }
): Promise<ChatAppFiles> {
  const canGet = live.can.includes('download')
  const wanted = messages.flatMap(({ at, files = [], noAccess }) =>
    canGet && !noAccess ? files.map((file) => ({ id: file.id, name: nameOf(file), at })) : []
  )
  const { promptLines, inlineImagePaths, notice } = await resolveInboundAttachments(
    {
      // Orca looks into the file itself whether it is a picture.
      listAttachments: () =>
        wanted.map(({ name }, index) => ({ key: String(index), name, kind: 'file' })),
      downloadAttachment: async ({ key }, { maxBytes, signal }) => {
        const { id, at } = wanted[Number(key)]!
        const fetchIt = () => fetchFile(live, { id, at, maxBytes }, options.folder, signal)
        let got = await fetchIt()
        if (!Buffer.isBuffer(got) && got.afterMs <= LONGEST_WAIT_MS) {
          await delay(got.afterMs, undefined, { signal })
          got = await fetchIt()
        }
        if (!Buffer.isBuffer(got)) {
          throw new InboundAttachmentError('failed')
        }
        return got
      }
    },
    null,
    { ...options, signal: live.gone }
  )
  const why = canGet ? 'its sender may not ask here' : 'Orca cannot get files from this chat app'
  const lines = messages.map(({ files = [], noAccess }) =>
    canGet && !noAccess
      ? promptLines.splice(0, files.length)
      : files.map((file) => `[file: ${nameOf(file)}, not attached: ${why}]`)
  )
  return { lines, images: inlineImagePaths, notice }
}

/** Never a path, and nothing that ends the line it stands in. */
const nameOf = ({ name = '' }: ChatFile): string =>
  name
    .split(/[\\/]/)
    .at(-1)!
    .replace(/[[\]\s<>]+/g, ' ')
    .replace(/^\.+$/, '')
    .trim() || 'file'

async function fetchFile(
  live: PluginChatConnection,
  file: { id: string; at: ChatMessageAt; maxBytes: number },
  parent: string,
  signal: AbortSignal
): Promise<Buffer | { afterMs: number }> {
  await mkdir(parent, { recursive: true, mode: 0o700 })
  const folder = await mkdtemp(join(parent, 'file-'))
  try {
    const path = join(folder, 'file')
    const said = await live.download({ ...file, path }, signal)
    if (said.kind === 'later' || said.kind === 'unknown') {
      const afterMs = said.kind === 'later' ? said.afterMs : undefined
      return { afterMs: Math.max(afterMs ?? 0, 1_000) }
    }
    if (said.kind === 'never' && said.why === 'too-long') {
      throw new InboundAttachmentError('too_large')
    }
    if (said.kind !== 'done') {
      throw new InboundAttachmentError('failed')
    }
    return await readOwnFile(path, file.maxBytes)
  } finally {
    // What stays, goes at the next start.
    await removeTree(folder).catch(() => undefined)
  }
}

/** Only what the plugin itself wrote there: a link would bring a file that nobody sent. */
async function readOwnFile(path: string, maxBytes: number): Promise<Buffer> {
  const named = await lstat(path)
  if (!named.isFile()) {
    throw new InboundAttachmentError('failed')
  }
  const { handle, stats } = await openLocalRegularFile(path)
  try {
    if (stats.ino !== named.ino || stats.dev !== named.dev || stats.nlink !== 1) {
      throw new InboundAttachmentError('failed')
    }
    return await readLocalFileBounded(handle, maxBytes, stats.size)
  } catch (error) {
    throw error instanceof FileTooLargeError ? new InboundAttachmentError('too_large') : error
  } finally {
    await handle.close()
  }
}
