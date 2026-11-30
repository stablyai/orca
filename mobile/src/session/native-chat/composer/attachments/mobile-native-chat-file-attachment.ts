import { formatNativeChatFileReference } from '../../../../../../src/shared/native-chat/input/composer/agent-image-paste'
import { chatTextAttachmentName } from '../../../../../../src/shared/native-chat/attachments/native-chat-text-attachment-references'
import { translate } from '../../../../i18n/mobile-i18n'
import {
  MOBILE_PICKED_FILE_MAX_BYTES,
  MobileFileTooLargeError,
  MobileUploadCancelledError,
  type PickedMobileFile
} from '../../../../platform/media-picking/media-picker-contract'
import type { AgentSessionAttachmentUploadCommitResult } from '../../../../../../src/shared/agent-session/agent-session-attachments'

export type PendingNativeChatFile = {
  readonly id: string
  readonly name: string
  readonly mime: string
  readonly byteLength: number
  readonly path: string | null
  /** Bytes the host has acknowledged while the upload runs. */
  readonly sentBytes?: number
}

export function nativeChatTextWithFileReferences(
  text: string,
  files: readonly { readonly path: string }[]
): string {
  if (files.length === 0) {
    return text
  }
  const joined = files.map((file) => formatNativeChatFileReference(file.path)).join(' ')
  return text.trim().length === 0 ? joined : `${text.trimEnd()}\n${joined}`
}

function nativeChatFileAttachFailureMessage(error: unknown, fileName?: string): string {
  if (error instanceof MobileFileTooLargeError) {
    return translate('chat.fileAttachment.overLimit', '{{fileName}} is over {{max}} MB', {
      fileName: error.fileName ?? translate('chat.fileAttachment.thatFile', 'That file'),
      max: Math.floor(MOBILE_PICKED_FILE_MAX_BYTES / (1024 * 1024))
    })
  }
  return fileName
    ? translate('chat.fileAttachment.uploadFailed', "Couldn't upload {{name}}", {
        name: chatTextAttachmentName(fileName)
      })
    : translate('chat.fileAttachment.attachFailed', "Couldn't attach that file")
}

// Keep successfully uploaded files when a later pick/upload fails; only the failing chip is removed.
export async function uploadPickedNativeChatFiles(args: {
  canContinue?: () => boolean
  picked: AsyncIterable<PickedMobileFile>
  upload: (
    file: PickedMobileFile,
    onProgress: (sentBytes: number) => void,
    id: string
  ) => Promise<AgentSessionAttachmentUploadCommitResult>
  nextId: () => string
  onPicked: (file: PendingNativeChatFile) => void
  onStored: (id: string, stored: AgentSessionAttachmentUploadCommitResult) => void
  onProgress?: (id: string, sentBytes: number) => void
  onFailed: (id: string) => void
  onError: (message: string) => void
}): Promise<void> {
  try {
    if (args.canContinue?.() === false) {
      return
    }
    for await (const file of args.picked) {
      if (args.canContinue?.() === false) {
        break
      }
      const id = args.nextId()
      args.onPicked({
        id,
        name: file.name,
        mime: file.mime,
        byteLength: file.byteLength,
        path: null
      })
      try {
        args.onStored(
          id,
          await args.upload(file, (sentBytes) => args.onProgress?.(id, sentBytes), id)
        )
      } catch (error) {
        args.onFailed(id)
        if (!(error instanceof MobileUploadCancelledError)) {
          args.onError(nativeChatFileAttachFailureMessage(error, file.name))
        }
      }
      if (args.canContinue?.() === false) {
        break
      }
    }
  } catch (error) {
    args.onError(nativeChatFileAttachFailureMessage(error))
  }
}
