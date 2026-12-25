// Per-session authorization for Claude Read calls into the shared attachment store (#53896).
import { realpath, stat } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { isAgentSessionAttachmentStorePath } from '../../../../shared/agent-session/agent-session-attachments'
import { parseAgentSessionAttachmentStorePath } from '../../../native-chat/agent-session-attachments/agent-session-attachment-references'
import type { AgentSessionAttachmentStore } from '../../../native-chat/agent-session-attachments/agent-session-attachment-store'
import { getAgentSessionAttachmentStore } from '../../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'

export type ClaudeAttachmentReadStore = Pick<
  AgentSessionAttachmentStore,
  'rootDir' | 'whenWritten' | 'uploaderSession'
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

/** True only for a canonical committed regular file uploaded directly for `sessionId` this launch.
 *  Journal retention claims are ignored because a message naming another chat's path creates one. */
export async function isClaudeSessionClaimedAttachmentRead(
  filePath: string,
  sessionId: string,
  store: ClaudeAttachmentReadStore
): Promise<boolean> {
  if (hasParentTraversalSegment(filePath)) {
    return false
  }
  try {
    // Reject store-external paths (including Windows UNC paths) before touching filePath with realpath.
    const realRoot = await realpath(store.rootDir)
    if (
      !parseAgentSessionAttachmentStorePath(store.rootDir, filePath) &&
      !parseAgentSessionAttachmentStorePath(realRoot, filePath)
    ) {
      return false
    }
    await store.whenWritten(filePath)
    const realFile = await realpath(filePath)
    const stored = parseAgentSessionAttachmentStorePath(realRoot, realFile)
    if (!stored) {
      return false
    }
    const info = await stat(realFile)
    if (!info.isFile()) {
      return false
    }
    return store.uploaderSession(join(store.rootDir, stored.uploadId, stored.name)) === sessionId
  } catch {
    return false
  }
}

export function defaultClaudeAttachmentReadStore(): ClaudeAttachmentReadStore | null {
  return getAgentSessionAttachmentStore()
}
