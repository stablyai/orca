// Saves a chat image the renderer converted to JPEG, beside the pastes a draft brings back.
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { AGENT_IMAGE_MAX_BYTES } from '../../../shared/clipboard/clipboard-image'
import { detectImageFileSignature } from '../../../shared/file-content/image-file-signature'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { shellInertFileName } from '../../window/clipboard/clipboard-image-temp-file'
import { nativeChatPasteFolder } from '../paste-files/native-chat-paste-files'

/** Only a JPEG the agent limit allows, named after its source; a local draft's copy lasts, an upload's sits in temp. */
export async function saveConvertedAgentImage(args: {
  name: string
  bytes: Uint8Array
  forLocalDraft: boolean
}): Promise<string> {
  if (
    !(args.bytes instanceof Uint8Array) ||
    args.bytes.byteLength > AGENT_IMAGE_MAX_BYTES ||
    detectImageFileSignature(args.bytes)?.mimeType !== 'image/jpeg'
  ) {
    throw new Error('Not a converted chat image')
  }
  const stem = path.basename(String(args.name)).replace(/\.[^.]*$/, '') || 'image'
  const folder = path.join(
    args.forLocalDraft === true ? nativeChatPasteFolder() : getAppEnvironment().getPath('temp'),
    `orca-paste-${randomUUID()}`
  )
  const filePath = path.join(folder, shellInertFileName(`${stem}.jpg`))
  await mkdir(folder, { recursive: true })
  await writeFile(filePath, args.bytes)
  return filePath
}
