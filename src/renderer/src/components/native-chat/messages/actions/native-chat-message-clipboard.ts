import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import type { ClipboardChatMessage } from '#shared/clipboard/clipboard-paste-content'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import {
  isChatAttachmentStorePath,
  nativeChatAttachmentDisplay
} from '#shared/native-chat/attachments/native-chat-text-attachment-references'

/** A local message's copy: the caption and stored files to publish, and its own text, which Reply quotes. */
export type NativeChatMessageCopy = ClipboardChatMessage & { markdown: string }

export function localChatMessageAttachments(
  message: NativeChatMessage,
  text: string,
  context: RuntimeFileOperationArgs | null | undefined
): NativeChatMessageCopy | undefined {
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
  // Only real attachment mentions leave the caption; code that quotes a store path stays.
  const display = nativeChatAttachmentDisplay(text, isChatAttachmentStorePath)
  for (const path of display.paths) {
    paths.add(path)
  }
  const caption = display.paths.length > 0 ? display.text.trim() : text
  return paths.size ? { text: caption, paths: [...paths], markdown: text } : undefined
}

export async function writeNativeChatMessage(value: string | ClipboardChatMessage): Promise<void> {
  if (typeof value === 'string') {
    return window.api.ui.writeClipboardText(value)
  }
  try {
    await window.api.ui.writeClipboardChatMessage(value.text, value.paths)
  } catch (error) {
    toast.error(translate('auto.components.editor.CheckRunCopyButton.failed', "Couldn't copy"))
    throw error
  }
}
