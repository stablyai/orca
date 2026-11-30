import { clipboard, ClipboardItem } from 'electron'
import { randomUUID } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { CHAT_CLIPBOARD_HTML_ATTRIBUTE } from '../../../shared/clipboard/clipboard-paste-content'
import { assertClipboardTextWriteWithinLimitWithYield } from '../../../shared/clipboard/clipboard-text'
import {
  NATIVE_FILE_DROP_MAX_PATHS,
  validateNativeFileDropPaths
} from '../../../shared/file-import/native-file-drop'
import { parseAgentSessionAttachmentStorePath } from '../../native-chat/agent-session-attachments/agent-session-attachment-references'
import type { AgentSessionAttachmentStore } from '../../native-chat/agent-session-attachments/agent-session-attachment-store'
import { nativeClipboardFormat, type ClipboardFormatReader } from './clipboard-formats'
import { publishClipboardOperation } from './clipboard-text-publisher'

const format = 'org.orca.chat-message-copy'
let lastCopy: { token: string; paths: string[] } | undefined

/** Only reattach the file list that this app published with this clipboard item. */
export async function isCopiedChatMessage(
  reader: ClipboardFormatReader,
  paths: string[]
): Promise<boolean> {
  const copy = lastCopy
  if (
    !copy ||
    !paths.length ||
    paths.length !== copy.paths.length ||
    !paths.every((path, i) => path === copy.paths[i])
  ) {
    return false
  }
  return (await reader.readBuffer(format)).toString() === copy.token
}

export async function writeChatMessageToClipboard(
  text: string,
  paths: unknown,
  getStore: (() => Promise<AgentSessionAttachmentStore | null>) | undefined
): Promise<void> {
  if (
    typeof text !== 'string' ||
    !Array.isArray(paths) ||
    !paths.length ||
    paths.length > NATIVE_FILE_DROP_MAX_PATHS ||
    !paths.every((path): path is string => typeof path === 'string')
  ) {
    throw new Error('Invalid chat clipboard data')
  }
  const admission = validateNativeFileDropPaths(paths)
  if (admission.status !== 'accepted') {
    throw new Error('Too many attachment paths to copy')
  }
  await publishClipboardOperation(text.length * 2 + admission.byteLength, async () => {
    await assertClipboardTextWriteWithinLimitWithYield(text)
    const store = await getStore?.()
    if (!store) {
      throw new Error('Attachment store unavailable')
    }
    const root = await realpath(store.rootDir)
    const files = await Promise.all(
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
    const token = randomUUID()
    const escaped = text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    await clipboard.write([
      new ClipboardItem({
        'text/plain': text,
        'text/html': `<pre ${CHAT_CLIPBOARD_HTML_ATTRIBUTE}="">${escaped}</pre>`,
        'text/uri-list': files.map((path) => pathToFileURL(path).href).join('\r\n'),
        [nativeClipboardFormat(format)]: token
      })
    ])
    lastCopy = { token, paths: files }
  })
}
