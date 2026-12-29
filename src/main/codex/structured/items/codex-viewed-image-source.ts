import { homedir, tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { dirname, isAbsolute, join, parse, resolve } from 'node:path'
import { isDescendantOrEqualExact } from '../../../filesystem/local-file-io/filesystem-path-containment'
import { parseAgentSessionAttachmentStorePath } from '../../../native-chat/agent-session-attachments/agent-session-attachment-references'
import { getAgentSessionAttachmentStore } from '../../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { nativeChatScratchFolderFor } from '../../../native-chat/conversation-files/native-chat-scratch-folder'
import { sanitizeAgentSessionAttachmentName } from '#shared/agent-session/agent-session-attachments'

export function viewedImageFile(path: string): string | null {
  try {
    const file = path.startsWith('file:') ? fileURLToPath(path) : path
    if (!isAbsolute(file) || /^[\\/]{2}/.test(file) || file.includes('\0')) {
      return null
    }
    return resolve(file)
  } catch {
    return null
  }
}

// macOS aliases /tmp and /var under /private. Snapshot reads need a root spelled like the file.
function rootForFile(root: string, file: string): string {
  if (process.platform !== 'darwin') {
    return root
  }
  const canonical = root.startsWith('/private/')
  if (
    canonical === file.startsWith('/private/') ||
    !/^\/(?:private\/)?(?:tmp|var)(?:\/|$)/.test(root)
  ) {
    return root
  }
  return canonical ? root.slice('/private'.length) : `/private${root}`
}

export function viewedImageScope(stateDirectory: string, sessionId: string, file: string) {
  if (isDescendantOrEqualExact(file, rootForFile(stateDirectory, file))) {
    const scratch = nativeChatScratchFolderFor(stateDirectory, sessionId)
    return isDescendantOrEqualExact(file, rootForFile(scratch, file))
      ? { boundary: stateDirectory, scope: scratch }
      : null
  }
  // Only transient host files. A replay must never read a reused temporary name.
  const roots = [rootForFile(tmpdir(), file), join(homedir(), '.cache')]
  if (process.platform !== 'win32') {
    roots.push(rootForFile('/tmp', file))
  }
  const scope = roots.find(
    (root) =>
      isAbsolute(root) &&
      dirname(root) !== root &&
      !/^[\\/]{2}/.test(root) &&
      isDescendantOrEqualExact(file, root)
  )
  return scope ? { boundary: scope, scope } : null
}

/** The copy's name without its extension: chats label an image by its file name. */
export function viewedImageCopyName(path: string): string {
  return sanitizeAgentSessionAttachmentName(parse(path).name)
}

export function matchesViewedImageSource(
  sessionId: string | undefined,
  saved: string,
  observed: unknown
): boolean {
  if (!sessionId || typeof observed !== 'string') {
    return false
  }
  const store = getAgentSessionAttachmentStore()
  if (!store) {
    return false
  }
  const file = viewedImageFile(observed)
  const copy = parseAgentSessionAttachmentStorePath(store.rootDir, saved)
  return (
    !!copy &&
    !!file &&
    !!viewedImageScope(dirname(store.rootDir), sessionId, file) &&
    parse(copy.name).name === viewedImageCopyName(file)
  )
}
