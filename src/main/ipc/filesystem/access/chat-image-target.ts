import { stat } from 'node:fs/promises'
import {
  filePreviewExtension,
  filePreviewForPath,
  streamsPreviewByRange
} from '../../../../shared/file-preview/file-preview-kind'
import {
  openLocalRegularFile,
  readImageFileSignature
} from '../../../filesystem/local-file-io/local-regular-file-read'
import { getAgentSessionAttachmentStore } from '../../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { windowsFsPath } from '../../../wsl/filesystem/wsl-unc-drive-fs-path'

/** Chat draws images only (PDFs need another surface); Telegram's `.jpg` links lead to extensionless files, so those count by their bytes. */
async function isChatImageTarget(filePath: string): Promise<boolean> {
  if (filePreviewForPath(filePath)?.kind === 'image') {
    return true
  }
  if (filePreviewExtension(filePath) !== '') {
    return false
  }
  // Devices are extensionless, and opening one (a serial port) can act on it.
  if (!(await stat(windowsFsPath(filePath))).isFile()) {
    return false
  }
  const { handle } = await openLocalRegularFile(filePath)
  try {
    return (await readImageFileSignature(handle)) !== null
  } finally {
    await handle.close()
  }
}

/** The same path, once a tool result's bytes have landed in the store. */
export async function writtenChatFile(filePath: string): Promise<string> {
  await getAgentSessionAttachmentStore()?.whenWritten(filePath)
  return filePath
}

/** Refuses a file whose real type is not the one its chat access kind names. */
export async function assertChatFileTarget(
  kind: 'chat-image' | 'chat-media',
  filePath: string
): Promise<void> {
  if (kind === 'chat-media') {
    if (!streamsPreviewByRange(filePreviewForPath(filePath))) {
      throw new Error('Access denied: a chat can only play local audio and video files.')
    }
  } else if (!(await isChatImageTarget(filePath))) {
    throw new Error('Access denied: a chat can only show local image files.')
  }
}
