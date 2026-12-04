// Saves a chat image the renderer converted to JPEG where its chat keeps attachments.
import { randomUUID } from 'node:crypto'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { AGENT_IMAGE_MAX_BYTES } from '../../../shared/clipboard/clipboard-image'
import { detectImageFileSignature } from '../../../shared/file-content/image-file-signature'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import type { ConvertedImageDestination } from '../../../shared/native-chat/input/composer/agent-inline-image-types'
import { shellInertFileName } from '../../window/clipboard/clipboard-image-temp-file'
import { nativeChatPasteFolder } from '../paste-files/native-chat-paste-files'
import { getAgentSessionAttachmentStore } from '../agent-session-attachments/agent-session-attachment-store-registry'

// Temp copies an upload or staging read once; only these may be discarded.
const temporaryCopies = new Set<string>()

/** Only a JPEG within the agent limit, named after its source. */
export async function saveConvertedAgentImage(args: {
  name: string
  bytes: Uint8Array
  destination: ConvertedImageDestination
}): Promise<string> {
  if (
    !(args.bytes instanceof Uint8Array) ||
    args.bytes.byteLength > AGENT_IMAGE_MAX_BYTES ||
    detectImageFileSignature(args.bytes)?.mimeType !== 'image/jpeg'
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
  await writeFile(filePath, args.bytes, { mode: 0o600, flag: 'wx' })
  if (temporary) {
    temporaryCopies.add(filePath)
  }
  return filePath
}

/** Removes temp copies once their upload or staging settled. */
export async function discardConvertedAgentImages(paths: unknown): Promise<void> {
  for (const filePath of Array.isArray(paths) ? paths : []) {
    if (typeof filePath === 'string' && temporaryCopies.delete(filePath)) {
      await rm(path.dirname(filePath), { recursive: true, force: true }).catch(() => {})
    }
  }
}
