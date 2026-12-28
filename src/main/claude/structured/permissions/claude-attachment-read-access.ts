// Allows a chat's Reads of its own attachments (#53896) and its own saved earlier conversation.
import { lstat, realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { isAgentSessionAttachmentStorePath } from '#shared/agent-session/agent-session-attachments'
import { parseAgentSessionAttachmentStorePath } from '../../../native-chat/agent-session-attachments/agent-session-attachment-references'
import type { AgentSessionAttachmentStore } from '../../../native-chat/agent-session-attachments/agent-session-attachment-store'
import { agentSessionContextSnapshotPath } from '../../../native-chat/conversation-context/agent-session-context-snapshots'
import { isSafeOwnedDirectory } from '#shared/secure-storage/owned-private-directory'
import { getAgentSessionAttachmentStore } from '../../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'

export type ClaudeAttachmentReadStore = Pick<
  AgentSessionAttachmentStore,
  'rootDir' | 'whenWritten' | 'uploadClaims'
>

function hasParentTraversalSegment(filePath: string): boolean {
  return filePath.split(/[\\/]/).includes('..')
}

/** Return the path when a Read may name this chat's own saved conversation: a copy, in Orca's private
 *  folder, of what the chat already holds. Any chat that has one, and its helpers, may read it. */
export function candidateOwnContextSnapshotPath(
  toolName: string,
  input: Record<string, unknown>,
  sessionId: string,
  store: Pick<ClaudeAttachmentReadStore, 'rootDir'> | null | undefined
): string | null {
  const filePath = input.file_path
  if (
    toolName !== 'Read' ||
    !store ||
    typeof filePath !== 'string' ||
    !isAbsolute(filePath) ||
    hasParentTraversalSegment(filePath)
  ) {
    return null
  }
  // Uploads and saved conversations are kept per state directory; this is the store's.
  const own = agentSessionContextSnapshotPath(dirname(store.rootDir), sessionId)
  return basename(filePath) === basename(own) ? own : null
}

/** The snapshot's real path when `filePath` is that or its own spelling, else null, as when it or its
 *  folder is a link. The same file check as for attachments: it covers the path at this moment, not
 *  what happens to the file afterwards. */
export async function ownContextSnapshotRealPath(
  path: string,
  filePath: string
): Promise<string | null> {
  try {
    const root = dirname(path)
    const [folder, file, realRoot] = await Promise.all([lstat(root), lstat(path), realpath(root)])
    const real = join(realRoot, basename(path))
    const named = [path, real].includes(resolve(filePath))
    return named && isSafeOwnedDirectory(folder) && file.isFile() ? real : null
  } catch {
    return null
  }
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
  try {
    // By its text first: resolving a path outside the store can contact the network share it names.
    if (
      !parseAgentSessionAttachmentStorePath(store.rootDir, filePath) &&
      !parseAgentSessionAttachmentStorePath(await realpath(store.rootDir), filePath)
    ) {
      return null
    }
    await store.whenWritten(filePath)
    const [realRoot, realFile] = await Promise.all([realpath(store.rootDir), realpath(filePath)])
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
