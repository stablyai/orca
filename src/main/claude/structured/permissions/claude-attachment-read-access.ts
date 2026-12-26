// Allows a chat's own attachment Reads (#53896) where the CLI was not given their folders.
import { lstat, realpath } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { isAgentSessionAttachmentStorePath } from '../../../../shared/agent-session/agent-session-attachments'
import { parseAgentSessionAttachmentStorePath } from '../../../native-chat/agent-session-attachments/agent-session-attachment-references'
import type { AgentSessionAttachmentStore } from '../../../native-chat/agent-session-attachments/agent-session-attachment-store'
import { getAgentSessionAttachmentStore } from '../../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'

export type ClaudeAttachmentReadStore = Pick<
  AgentSessionAttachmentStore,
  'rootDir' | 'whenWritten' | 'uploadClaims'
>

function hasParentTraversalSegment(filePath: string): boolean {
  return filePath.split(/[\\/]/).includes('..')
}

/** Return the target path when a Read call points lexically into the attachment store. */
export function candidateSessionAttachmentReadPath(
  toolName: string,
  input: Record<string, unknown>,
  store: ClaudeAttachmentReadStore | null | undefined
): string | null {
  if (toolName !== 'Read' || !store) {
    return null
  }
  const filePath = input.file_path
  if (
    typeof filePath !== 'string' ||
    !isAbsolute(filePath) ||
    hasParentTraversalSegment(filePath)
  ) {
    return null
  }
  return isAgentSessionAttachmentStorePath(filePath) ||
    parseAgentSessionAttachmentStorePath(store.rootDir, filePath) !== null
    ? filePath
    : null
}

/** The real path of a committed regular file in the store that a message of `sessionId` claims, or
 *  null. The read must open this path, so a link changed after the check leads nowhere else. */
export async function claimedAttachmentRealPath(
  filePath: string,
  sessionId: string,
  store: ClaudeAttachmentReadStore
): Promise<string | null> {
  if (hasParentTraversalSegment(filePath)) {
    return null
  }
  try {
    // Reject store-external paths (including Windows UNC paths) before touching filePath with realpath.
    const preRoot = await realpath(store.rootDir).catch(() => null)
    if (
      !parseAgentSessionAttachmentStorePath(store.rootDir, filePath) &&
      !(preRoot && parseAgentSessionAttachmentStorePath(preRoot, filePath))
    ) {
      return null
    }
    await store.whenWritten(filePath)
    const realRoot = await realpath(store.rootDir)
    const realFile = await realpath(filePath)
    const stored = parseAgentSessionAttachmentStorePath(realRoot, realFile)
    if (!stored || !(await lstat(realFile)).isFile()) {
      return null
    }
    const claiming = await store.uploadClaims(stored.uploadId)
    return claiming.includes(sessionId) ? realFile : null
  } catch {
    return null
  }
}

export function defaultClaudeAttachmentReadStore(): ClaudeAttachmentReadStore | null {
  return getAgentSessionAttachmentStore()
}
