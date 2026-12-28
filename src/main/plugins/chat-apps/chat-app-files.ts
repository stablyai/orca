import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type {
  ChatFile,
  ChatIncoming,
  ChatMessageAt
} from '#shared/plugins/workers/plugin-chat-protocol'
import {
  InboundAttachmentError,
  resolveInboundAttachments
} from '../../external-conversations/connector-inbound-attachments'
import type { PluginChatConnection } from '../workers/parent-process/plugin-worker-chat-connections'

/** What the assistant reads about the files, and the pictures it sees. */
export type ChatAppFiles = {
  own: string[]
  quoted: string[]
  images: string[]
  notice: string | null
}

/** Saves the files of a message and of the one it is about, as far as the plugin can bring them. */
export async function saveChatAppFiles(
  live: PluginChatConnection | undefined,
  { id, chat, thread, files: own = [] }: ChatIncoming,
  quoted: (NonNullable<ChatIncoming['replyTo']> & { noAccess?: true }) | undefined,
  options: { agent: string; ensureChat: () => Promise<unknown> }
): Promise<ChatAppFiles> {
  const canGet = live?.can.includes('download')
  const placeOf = (message: string) => ({ chat: chat.id, ...(thread ? { thread } : {}), message })
  const named = (files: ChatFile[], why: string) =>
    files.map((file) => `[file: ${nameOf(file)}, not attached: ${why}]`)
  const theirs = quoted?.files ?? []
  const wanted = [
    ...own.map((file) => ({ id: file.id, name: nameOf(file), at: placeOf(id) })),
    ...(quoted?.noAccess ? [] : theirs).map((file) => ({
      id: file.id,
      name: nameOf(file),
      at: placeOf(quoted!.id)
    }))
  ]
  if (!live || !canGet) {
    const why = 'Orca cannot get files from this chat app'
    return { own: named(own, why), quoted: named(theirs, why), images: [], notice: null }
  }
  const { promptLines, inlineImagePaths, notice } = await resolveInboundAttachments(
    {
      // Orca looks into the file itself whether it is a picture.
      listAttachments: () =>
        wanted.map(({ name }, index) => ({ key: String(index), name, kind: 'file' })),
      downloadAttachment: ({ key }, { maxBytes }) => {
        const { id, at } = wanted[Number(key)]!
        return fetchFile(live, { id, at }, maxBytes)
      }
    },
    null,
    options
  )
  return {
    own: promptLines.slice(0, own.length),
    quoted: quoted?.noAccess
      ? named(theirs, 'its sender may not ask here')
      : promptLines.slice(own.length),
    images: inlineImagePaths,
    notice
  }
}

const nameOf = ({ name }: ChatFile): string => name ?? 'file'

async function fetchFile(
  live: PluginChatConnection,
  file: { id: string; at: ChatMessageAt },
  maxBytes: number
): Promise<Buffer> {
  const folder = await mkdtemp(join(tmpdir(), 'orca-chat-file-'))
  try {
    const path = join(folder, 'file')
    const said = await live.download({ ...file, path, maxBytes })
    if (said.kind === 'never' && said.why === 'too-long') {
      throw new InboundAttachmentError('too_large')
    }
    if (said.kind !== 'done') {
      throw new InboundAttachmentError('failed')
    }
    if ((await stat(path)).size > maxBytes) {
      throw new InboundAttachmentError('too_large')
    }
    return await readFile(path)
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}
