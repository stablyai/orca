import { dirname, isAbsolute, parse, resolve } from 'node:path'
import { isDescendantOrEqualExact } from '../../../filesystem/local-file-io/filesystem-path-containment'
import { parseAgentSessionAttachmentStorePath } from '../../../native-chat/agent-session-attachments/agent-session-attachment-references'
import { getAgentSessionAttachmentStore } from '../../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { nativeChatScratchFolderFor } from '../../../native-chat/conversation-files/native-chat-scratch-folder'
import { sanitizeAgentSessionAttachmentName } from '../../../../shared/agent-session/agent-session-attachments'

/** The copy's name without its extension: chats label an image by its file name. */
export function viewedImageCopyName(path: string): string {
  return sanitizeAgentSessionAttachmentName(parse(path).name)
}

export function matchesViewedImageSource(
  sessionId: string | undefined,
  saved: string,
  observed: unknown
): boolean {
  if (!sessionId || typeof observed !== 'string' || !isAbsolute(observed)) {
    return false
  }
  const store = getAgentSessionAttachmentStore()
  if (!store) {
    return false
  }
  const copy = parseAgentSessionAttachmentStorePath(store.rootDir, saved)
  return (
    !!copy &&
    isDescendantOrEqualExact(
      resolve(observed),
      nativeChatScratchFolderFor(dirname(store.rootDir), sessionId)
    ) &&
    parse(copy.name).name === viewedImageCopyName(observed)
  )
}
