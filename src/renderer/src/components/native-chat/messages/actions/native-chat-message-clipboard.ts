import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { AGENT_SESSION_ATTACHMENTS_DIR_NAME } from '#shared/agent-session/agent-session-attachments'
import type { ClipboardChatMessage } from '#shared/clipboard/clipboard-paste-content'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import {
  isChatAttachmentStorePath,
  nativeChatTextAttachmentParts
} from '#shared/native-chat/attachments/native-chat-text-attachment-references'

export function localChatMessageAttachments(
  message: NativeChatMessage,
  text: string,
  context: RuntimeFileOperationArgs | null | undefined
): ClipboardChatMessage | undefined {
  if (
    message.role !== 'user' ||
    message.from ||
    context?.target.kind !== 'local' ||
    context.expectedExecutionHostId !== 'local' ||
    context.connectionId ||
    isWebClientLocation()
  ) {
    return undefined
  }
  const paths = new Set<string>()
  for (const block of message.blocks) {
    if (
      block.type === 'image-ref' &&
      block.path &&
      !block.url &&
      isChatAttachmentStorePath(block.path)
    ) {
      paths.add(block.path)
    }
  }
  let caption = text
  if (text.includes(AGENT_SESSION_ATTACHMENTS_DIR_NAME)) {
    const parts = nativeChatTextAttachmentParts(text, true, isChatAttachmentStorePath)
    if (parts.some((part) => part.path)) {
      caption = parts
        .map((part) => {
          if (!part.path) {
            return part.text
          }
          paths.add(part.path)
          return ''
        })
        .join('')
        .trim()
    }
  }
  return paths.size ? { text: caption, paths: [...paths] } : undefined
}

export async function writeNativeChatMessage(value: string | ClipboardChatMessage): Promise<void> {
  if (typeof value === 'string') {
    return window.api.ui.writeClipboardText(value)
  }
  try {
    await window.api.ui.writeClipboardChatMessage(value.text, value.paths)
  } catch (error) {
    // Files can be gone or unreachable from this process; the words still copy as they did before.
    if (value.text) {
      return window.api.ui.writeClipboardText(value.text)
    }
    toast.error(translate('auto.components.editor.CheckRunCopyButton.failed', "Couldn't copy"))
    throw error
  }
}
