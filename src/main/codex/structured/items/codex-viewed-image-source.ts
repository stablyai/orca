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

function darwinPrivateAlias(path: string): string | null {
  const normalized = path.replace(/\/+$/, '')
  if (normalized === '/tmp' || normalized.startsWith('/tmp/') || normalized.startsWith('/var/')) {
    return `/private${normalized}`
  }
  if (
    normalized === '/private/tmp' ||
    normalized.startsWith('/private/tmp/') ||
    normalized.startsWith('/private/var/')
  ) {
    return normalized.slice('/private'.length)
  }
  return null
}

export function viewedImageScope(
  stateDirectory: string,
  sessionId: string,
  file: string,
  options?: {
    platform?: NodeJS.Platform
    tempDir?: string
    homeDir?: string
  }
) {
  const platform = options?.platform ?? process.platform
  const scratch = nativeChatScratchFolderFor(stateDirectory, sessionId)
  const stateAlias = platform === 'darwin' ? darwinPrivateAlias(stateDirectory) : null
  if (
    isDescendantOrEqualExact(file, stateDirectory) ||
    (stateAlias !== null && isDescendantOrEqualExact(file, stateAlias))
  ) {
    const scratchAlias = stateAlias ? nativeChatScratchFolderFor(stateAlias, sessionId) : null
    return isDescendantOrEqualExact(file, scratch) ||
      (scratchAlias !== null && isDescendantOrEqualExact(file, scratchAlias))
      ? { boundary: stateDirectory, scope: scratch }
      : null
  }
  const tempRoot = options?.tempDir ?? tmpdir()
  // Only transient host files. A replay must never read a reused temporary name.
  const roots = [tempRoot]
  if (platform === 'darwin') {
    const tempAlias = darwinPrivateAlias(tempRoot)
    if (tempAlias) {
      roots.push(tempAlias)
    }
  }
  roots.push(join(options?.homeDir ?? homedir(), '.cache'))
  if (platform !== 'win32') {
    roots.push('/tmp')
  }
  if (platform === 'darwin') {
    roots.push('/private/tmp')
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
