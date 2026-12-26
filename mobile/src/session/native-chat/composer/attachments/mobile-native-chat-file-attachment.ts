import { formatNativeChatFileReference } from '../../../../../../src/shared/native-chat/input/composer/agent-image-paste'
import { chatTextAttachmentName } from '../../../../../../src/shared/native-chat/attachments/native-chat-text-attachment-references'
import { translate } from '../../../../i18n/mobile-i18n'
import { RpcRefusedError } from '../../../../transport/rpc/rpc-refused-error'
import { hostRpcErrorText } from '../../../../transport/rpc/rpc-refusal-message'
import {
  MobileFileTooLargeError,
  type PickedMobileFile
} from '../../../../platform/media-picking/media-picker-contract'
import type { AgentSessionAttachmentUploadCommitResult } from '../../../../../../src/shared/agent-session/agent-session-attachments'

export type PendingNativeChatFile = {
  readonly id: string
  readonly name: string
  readonly mime: string
  readonly byteLength: number
  readonly path: string | null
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
    const named = error.fileName ?? translate('chat.fileAttachment.thatFile', 'That file')
    return error.maxBytes === null
      ? translate('chat.fileAttachment.tooLargeToPick', '{{fileName}} is too large to pick', {
          fileName: named
        })
      : translate('chat.fileAttachment.overLimit', '{{fileName}} is over {{max}} MB', {
          fileName: named,
          max: Math.floor(error.maxBytes / (1024 * 1024))
        })
  }
  // The host's refusal says why, such as a WSL or remote terminal that cannot take files.
  if (error instanceof RpcRefusedError && error.message) {
    return hostRpcErrorText(error, translate)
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
  upload: (file: PickedMobileFile) => Promise<AgentSessionAttachmentUploadCommitResult>
  nextId: () => string
  onPicked: (file: PendingNativeChatFile) => void
  onStored: (id: string, stored: AgentSessionAttachmentUploadCommitResult) => void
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
        args.onStored(id, await args.upload(file))
      } catch (error) {
        args.onFailed(id)
        args.onError(nativeChatFileAttachFailureMessage(error, file.name))
      }
      if (args.canContinue?.() === false) {
        break
      }
    }
  } catch (error) {
    args.onError(nativeChatFileAttachFailureMessage(error))
  }
}
