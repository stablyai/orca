import { lstat, realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, sep } from 'node:path'
import { BOT_SENT_FILES_FRAME_KIND, botSentFilesText } from '#shared/bots/connectors/bot-sent-files'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import { AGENT_SESSION_TURN_NOTICE_PRESENTATION } from '#shared/agent-session/journal/agent-session-turn-notice'
import { isChatAttachmentStorePath } from '#shared/native-chat/attachments/native-chat-text-attachment-references'
import * as attachments from '../../native-chat/agent-session-attachments/agent-session-attachment-store'
import { getAgentSessionAttachmentStore } from '../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import * as bounds from '../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { copyLocalAttachmentToStore } from '../chats/bot-attachment-images'
import { writeInChatThrough } from '../chats/bot-chat-status-line'

/** `version` is the file's as its send began; null for a link or anything but a file. */
export type SendingFile = { path: string; version: string | null }

async function versionOf(path: string): Promise<string | null> {
  const info = isAbsolute(path) ? await lstat(path).catch(() => null) : null
  return info?.isFile() ? [info.dev, info.ino, info.mtimeMs, info.size].join(':') : null
}

export async function sendingFile(path: string): Promise<SendingFile> {
  return { path, version: await versionOf(path) }
}

/** Copies of files offered in Teams, until the person answers (bot-offered-files.ts). */
export const offersFolder = (): string => join(getProfileUserDataPath(), 'teams-offers')

/** Whether a chat may send a file: not one that is stored for another chat, nor a copy that was offered. */
export async function mayBeSentFrom(
  sessionId: string,
  path: string,
  store = getAgentSessionAttachmentStore()
): Promise<boolean> {
  const file = await realpath(path).catch(() => path)
  const offers = await realpath(offersFolder()).catch(offersFolder)
  if (file.startsWith(offers + sep)) {
    return false
  }
  const isStored = isChatAttachmentStorePath(file)
  return !isStored || (await store?.claimingSessions(path))?.includes(sessionId) === true
}

/** A copy of what was sent, or the chat's own stored file; null when the file is no longer that. */
async function keptCopy(
  store: attachments.AgentSessionAttachmentStore,
  sessionId: string,
  { path, version }: SendingFile
): Promise<string | null> {
  if (!version || (await versionOf(path)) !== version) {
    return null
  }
  if (!(await mayBeSentFrom(sessionId, path, store))) {
    return null
  }
  if (isChatAttachmentStorePath(await realpath(path))) {
    return path
  }
  const copy = await copyLocalAttachmentToStore(store, path, () => new Error('not kept'), true)
  if ((await versionOf(path)) === version) {
    return copy
  }
  await attachments.removeQuietly(dirname(copy))
  return null
}

/** Shows files a chat app took in the assistant's own chat. They went either way, so it never throws. */
export async function noteSentFiles(
  sessionId: string,
  { id, text, files }: { id: string; text?: string; files: readonly SendingFile[] }
): Promise<void> {
  const host = getStructuredAgentSessionHost()
  const store = getAgentSessionAttachmentStore()
  // A room draws only its members' turns.
  if (!host || !store || files.length === 0 || isBotGroupMemberSession(sessionId)) {
    return
  }
  const shown: { name: string; path?: string }[] = []
  // One at a time: ten 50 MB copies at once would crowd out the chat's own writes.
  for (const file of files) {
    const path = await keptCopy(store, sessionId, file).catch(() => null)
    shown.push({ name: basename(file.path), ...(path ? { path } : {}) })
  }
  // Older builds refuse a chat with a field they don't know, so the files ride in a frame they keep.
  const payload = bounds.boundPayload(JSON.stringify(shown), bounds.PROVIDER_FRAME_PAYLOAD_LIMITS)
  const body = {
    kind: 'status' as const,
    text: botSentFilesText(shown, text),
    presentation: AGENT_SESSION_TURN_NOTICE_PRESENTATION,
    providerFrame: { provider: 'orca' as const, kind: BOT_SENT_FILES_FRAME_KIND, payload }
  }
  await writeInChatThrough(host, sessionId, body, 'sent-files:', id)
  // A send already noted, or a row that didn't land, leaves these copies to no one.
  const copies = shown.flatMap(({ path }, i) => (path && path !== files[i]?.path ? [path] : []))
  for (const copy of copies.map((path) => dirname(path))) {
    const claims = await store.uploadClaims(basename(copy)).catch(() => null)
    if (claims?.length === 0) {
      await attachments.removeQuietly(copy)
    }
  }
}

const STAGED_MAX = 200
const staged = new Map<string, SendingFile>()

/** Remembers the file an upload slot was cut for, until a post by the same chat takes it. */
export async function stageSentFile(
  slot: string,
  path: string,
  upload: { name: string; size: number }
): Promise<void> {
  const file = await sendingFile(path)
  const same = basename(path) === upload.name && file.version?.endsWith(`:${upload.size}`)
  staged.set(slot, same ? file : { path: upload.name, version: null })
  const [oldest = slot] = staged.keys()
  if (staged.size > STAGED_MAX) {
    staged.delete(oldest)
  }
}

/** The files behind a post's slots, once: asked again, the post is already noted. */
export function takeStagedFiles(slots: readonly string[]): SendingFile[] {
  const files = slots.flatMap((slot) => staged.get(slot) ?? [])
  slots.forEach((slot) => staged.delete(slot))
  return files
}
