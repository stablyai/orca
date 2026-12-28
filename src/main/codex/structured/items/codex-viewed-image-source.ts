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

export function viewedImageScope(stateDirectory: string, sessionId: string, file: string) {
  const scratch = nativeChatScratchFolderFor(stateDirectory, sessionId)
  if (isDescendantOrEqualExact(file, stateDirectory)) {
    return isDescendantOrEqualExact(file, scratch)
      ? { boundary: stateDirectory, scope: scratch }
      : null
  }
  // Only transient host files. A replay must never read a reused temporary name.
  const roots = [tmpdir(), join(homedir(), '.cache')]
  if (process.platform !== 'win32') {
    roots.push('/tmp')
  }
  // macOS /tmp and /var are symlinks to /private/...; tools may hand over the canonical spelling.
  const spellings =
    process.platform === 'darwin'
      ? roots.flatMap((root) => {
          if (root.startsWith('/private/')) {
            return [root, root.slice('/private'.length)]
          }
          if (root === '/tmp' || root.startsWith('/var/')) {
            return [root, `/private${root}`]
          }
          return [root]
        })
      : roots
  const scope = spellings.find(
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
