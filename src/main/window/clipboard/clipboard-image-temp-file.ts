import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

import { SshHostNotServedError } from '../../providers/ssh-host-not-served-error'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { assertClipboardImageByteLengthWithinLimit } from '../../../shared/clipboard/clipboard-image'
import {
  agentSessionPastedImageName,
  sanitizeAgentSessionAttachmentName,
  type AgentSessionAttachmentClipboardTarget
} from '../../../shared/agent-session/agent-session-attachments'
import { detectImageFileExtension } from '../../../shared/file-content/image-file-signature'
import { nativeChatPasteFolder } from '../../native-chat/paste-files/native-chat-paste-files'

export type SaveClipboardImageAsTempFileArgs = {
  connectionId?: string | null
  /** A phone-picked file's own name; without it the paste is named by its image bytes. */
  fileName?: string
  runtimeEnvironmentId?: string | null
  /** With `runtimeEnvironmentId`: store the image as an attachment of this structured chat. */
  agentSessionAttachment?: AgentSessionAttachmentClipboardTarget
  /** A native-chat composer paste: kept in Orca's paste folder so its draft can bring it back. */
  forNativeChatDraft?: boolean
  /** With forNativeChatDraft, sends claim local structured-chat pastes from the chat attachment store. */
  forStructuredChat?: boolean
  /** A marked image Orca drew for chat notes, saved where a paste would be instead of reading the clipboard. */
  png?: Uint8Array
  /** Desktop: the paste event's PNG; the native clipboard is read only when it holds no usable image. */
  eventImageBytes?: Uint8Array
  /** Refuse instead of falling back to the OS clipboard when `eventImageBytes` cannot be decoded. */
  noClipboardFallback?: boolean
}

// The path is typed into terminals, so keep no character a shell would expand.
export function shellInertFileName(name: string): string {
  return sanitizeAgentSessionAttachmentName(name).replace(/[^\p{L}\p{M}\p{N} ._-]/gu, '_')
}

export async function saveClipboardImageBufferAsTempFile(
  buffer: Buffer,
  args?: SaveClipboardImageAsTempFileArgs
): Promise<string> {
  assertClipboardImageByteLengthWithinLimit(buffer.byteLength)

  if (args?.connectionId) {
    throw new SshHostNotServedError(args.connectionId)
  }

  // Composer drafts must restore pastes after restart; terminal/editor/phone pastes use OS temp.
  let folder = getAppEnvironment().getPath('temp')
  if (args?.forNativeChatDraft === true) {
    folder = nativeChatPasteFolder()
    await fs.mkdir(folder, { recursive: true })
  }
  // A picked file keeps its own name, so the paste gets a folder to stay unique.
  const tempPath = args?.fileName
    ? path.join(folder, `orca-paste-${randomUUID()}`, shellInertFileName(args.fileName))
    : path.join(
        folder,
        // Phone picks are often JPEG or HEIC; agents trust the extension over the bytes.
        agentSessionPastedImageName(Date.now(), randomUUID(), detectImageFileExtension(buffer))
      )
  if (args?.fileName) {
    await fs.mkdir(path.dirname(tempPath), { recursive: true })
  }
  await fs.writeFile(tempPath, buffer)
  return tempPath
}
