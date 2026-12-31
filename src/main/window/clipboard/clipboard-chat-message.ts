import { clipboard, ClipboardItem } from 'electron'
import { randomUUID } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { CHAT_CLIPBOARD_HTML_ATTRIBUTE } from '#shared/clipboard/clipboard-paste-content'
import { assertClipboardTextWriteWithinLimitWithYield } from '#shared/clipboard/clipboard-text'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { validateNativeFileDropPaths } from '#shared/file-import/native-file-drop'
import { parseAgentSessionAttachmentStorePath } from '../../native-chat/agent-session-attachments/agent-session-attachment-references'
import type { AgentSessionAttachmentStore } from '../../native-chat/agent-session-attachments/agent-session-attachment-store'
import { CLIPBOARD_FILE_RESOLUTION_TIMEOUT_MS } from './clipboard-file-copy'
import {
  CLIPBOARD_FORMAT_READ_MAX_BYTES,
  nativeClipboardFormat,
  type ClipboardFormatReader
} from './clipboard-formats'
import { publishClipboardOperation } from './clipboard-text-publisher'

const format = 'org.orca.chat-message-copy'
let lastCopy: { token: string; paths: string[]; text: string } | undefined

/** Pair the verified file list with the caption published under the same token. */
export async function readCopiedChatMessageText(
  reader: ClipboardFormatReader,
  paths: string[]
): Promise<string | undefined> {
  const copy = lastCopy
  if (
    !copy ||
    !paths.length ||
    paths.length !== copy.paths.length ||
    !paths.every((path, i) => path === copy.paths[i])
  ) {
    return undefined
  }
  return (await reader.readBuffer(format)).toString() === copy.token ? copy.text : undefined
}

type GetAttachmentStore = () => Promise<AgentSessionAttachmentStore | null>

async function resolveChatClipboardFiles(paths: string[], getStore?: GetAttachmentStore) {
  const store = await getStore?.()
  if (!store) {
    throw new Error('Attachment store unavailable')
  }
  const root = await realpath(store.rootDir)
  return Promise.all(
    paths.map(async (path) => {
      const entry = parseAgentSessionAttachmentStorePath(store.rootDir, path)
      if (!entry) {
        throw new Error('Invalid chat attachment')
      }
      await store.whenWritten(path)
      const canonical = await realpath(path)
      if (
        store.isUploadInFlight(entry.uploadId) ||
        canonical !== join(root, entry.uploadId, entry.name) ||
        !(await lstat(canonical)).isFile()
      ) {
        throw new Error('Chat attachment unavailable')
      }
      return canonical
    })
  )
}

/** The stored files as a `text/uri-list` the paste reader can read back whole. */
async function resolveChatClipboardUriList(paths: string[], getStore?: GetAttachmentStore) {
  const files = await waitForPromiseWithSignal(
    resolveChatClipboardFiles(paths, getStore),
    AbortSignal.timeout(CLIPBOARD_FILE_RESOLUTION_TIMEOUT_MS)
  )
  const uriList = files.map((path) => pathToFileURL(path).href).join('\r\n')
  // Percent-encoding can grow admitted paths past what a paste reads back.
  if (Buffer.byteLength(uriList) > CLIPBOARD_FORMAT_READ_MAX_BYTES) {
    throw new Error('Too many attachment paths to copy')
  }
  return { files, uriList }
}

type WaylandWrite = (input: string, args?: string[]) => Promise<void>

/** Publishes the caption, HTML, file list and a fresh token as one clipboard item; returns the token. */
async function publishChatMessage(
  text: string,
  uriList: string,
  writeWayland: WaylandWrite | undefined
): Promise<string> {
  const token = randomUUID()
  const escaped = text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  const html = `<pre ${CHAT_CLIPBOARD_HTML_ATTRIBUTE}="">${escaped}</pre>`
  if (writeWayland) {
    const parts = [text, html, uriList, token]
    await writeWayland(parts.join(''), [
      '--chat-message',
      ...parts.map((part) => String(Buffer.byteLength(part)))
    ])
    return token
  }
  await clipboard.write([
    new ClipboardItem({
      'text/plain': text,
      'text/html': html,
      'text/uri-list': uriList,
      [nativeClipboardFormat(format)]: token
    })
  ])
  return token
}

async function writePlainCaption(text: string, writeWayland: WaylandWrite | undefined) {
  if (writeWayland) {
    await writeWayland(text)
    return
  }
  await clipboard.writeText(text)
}

/** Publishes the caption with its stored files; without them, the caption alone as plain text. */
export async function writeChatMessageToClipboard(
  text: string,
  paths: unknown,
  getStore: GetAttachmentStore | undefined
): Promise<void> {
  if (
    typeof text !== 'string' ||
    !Array.isArray(paths) ||
    !paths.length ||
    !paths.every((path): path is string => typeof path === 'string')
  ) {
    throw new Error('Invalid chat clipboard data')
  }
  const admission = validateNativeFileDropPaths(paths)
  const pathBytes = admission.status === 'accepted' ? admission.byteLength : 0
  await publishClipboardOperation(text.length * 2 + pathBytes, async (writeWayland) => {
    await assertClipboardTextWriteWithinLimitWithYield(text)
    try {
      if (admission.status !== 'accepted') {
        throw new Error('Too many attachment paths to copy')
      }
      const { files, uriList } = await resolveChatClipboardUriList(paths, getStore)
      const token = await publishChatMessage(text, uriList, writeWayland)
      lastCopy = { token, paths: files, text }
    } catch (error) {
      // Files can be too many, gone or out of this process's reach; the words still copy as before.
      if (!text) {
        throw error
      }
      await writePlainCaption(text, writeWayland)
    }
  })
}
