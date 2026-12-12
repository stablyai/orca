import { createHash } from 'node:crypto'
import { dirname, isAbsolute, parse, resolve } from 'node:path'
import { isDescendantOrEqualExact } from '../../../filesystem/local-file-io/filesystem-path-containment'
import { parseAgentSessionAttachmentStorePath } from '../../../native-chat/agent-session-attachments/agent-session-attachment-references'
import { getAgentSessionAttachmentStore } from '../../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { nativeChatScratchFolderFor } from '../../../native-chat/conversation-files/native-chat-scratch-folder'

export function viewedImageSourceName(path: string): string {
  return `view-${createHash('sha256').update(resolve(path)).digest('hex')}`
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
    parse(copy.name).name === viewedImageSourceName(observed)
  )
}
