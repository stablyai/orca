import { randomUUID } from 'node:crypto'
import { mkdir, rm, rmdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { AGENT_IMAGE_MAX_BYTES } from '../../../shared/clipboard/clipboard-image'
import { detectImageFileSignature } from '../../../shared/file-content/image-file-signature'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import {
  AGENT_SESSION_ATTACHMENT_MAX_BYTES,
  sanitizeAgentSessionAttachmentName
} from '../../../shared/agent-session/agent-session-attachments'
import {
  agentInlineImageMimeType,
  type AgentImageSaveArgs
} from '../../../shared/native-chat/input/composer/agent-inline-image-types'
import { shellInertFileName } from '../../window/clipboard/clipboard-image-temp-file'
import { nativeChatPasteFolder } from '../paste-files/native-chat-paste-files'
import { getAgentSessionAttachmentStore } from '../agent-session-attachments/agent-session-attachment-store-registry'

// Temp copies an upload or staging read once; only these may be discarded.
const temporaryCopies = new Set<string>()

export async function saveConvertedAgentImage(args: AgentImageSaveArgs): Promise<string> {
  if (args.preserveOriginal === true) {
    const store = getAgentSessionAttachmentStore()
    // A name like `..png` has an inline extension but loses it when the store strips leading dots.
    const name = String(args.name).replace(/^\.{2,}([a-z]+)$/i, 'image.$1')
    // Validate the exact portable leaf that storeFile will produce from the original name.
    const mimeType = agentInlineImageMimeType(sanitizeAgentSessionAttachmentName(name))
    if (
      args.destination !== 'chat-store' ||
      !store ||
      !mimeType ||
      !(args.bytes instanceof Uint8Array) ||
      args.bytes.byteLength > AGENT_SESSION_ATTACHMENT_MAX_BYTES ||
      detectImageFileSignature(args.bytes)?.mimeType !== mimeType
    ) {
      throw new Error('Not an inline image for the local chat store')
    }
    return store.storeFile(name, Buffer.from(args.bytes))
  }
  if (
    !(args.bytes instanceof Uint8Array) ||
    args.bytes.byteLength > AGENT_IMAGE_MAX_BYTES ||
    detectImageFileSignature(args.bytes)?.mimeType !== 'image/jpeg' ||
    !['chat-store', 'paste-folder', 'temp'].includes(args.destination)
  ) {
    throw new Error('Not a converted chat image')
  }
  const name = shellInertFileName(
    `${path.basename(String(args.name)).replace(/\.[^.]*$/, '') || 'image'}.jpg`
  )
  // A local structured chat claims it from its store on send, and the store sweeps it if never sent.
  const store = args.destination === 'chat-store' ? getAgentSessionAttachmentStore() : null
  if (store) {
    return store.storeFile(name, Buffer.from(args.bytes))
  }
  const temporary = args.destination === 'temp'
  const folder = path.join(
    temporary ? getAppEnvironment().getPath('temp') : nativeChatPasteFolder(),
    `orca-paste-${randomUUID()}`
  )
  const filePath = path.join(folder, name)
  // A photo can be private and temp can be shared with other accounts.
  await mkdir(folder, { recursive: true, mode: 0o700 })
  try {
    await writeFile(filePath, args.bytes, { mode: 0o600, flag: 'wx' })
  } catch (error) {
    await rm(folder, { recursive: true, force: true })
    throw error
  }
  if (temporary) {
    temporaryCopies.add(filePath)
  }
  return filePath
}

export async function discardConvertedAgentImages(paths: unknown): Promise<void> {
  for (const filePath of Array.isArray(paths) ? paths : []) {
    if (typeof filePath === 'string' && temporaryCopies.delete(filePath)) {
      // Only the file Orca wrote, then its folder if nothing else landed there.
      await rm(filePath, { force: true }).catch(() => {})
      await rmdir(path.dirname(filePath)).catch(() => {})
    }
  }
}
