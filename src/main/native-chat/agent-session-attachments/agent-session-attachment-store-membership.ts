import { join, relative } from 'node:path'
import { realpathWithoutArchiveLock } from '../../filesystem/asar-transparent-fs'
import { parseAgentSessionAttachmentStorePath } from './agent-session-attachment-references'

/** The stat caller already authorized and found a regular file. Certify reuse only in this store. */
export async function isCurrentChatAttachment(
  root: string | undefined,
  filePath: string
): Promise<boolean> {
  const entry = root && parseAgentSessionAttachmentStorePath(root, filePath)
  if (!root || !entry) {
    return false
  }
  try {
    const [realRoot, realFile] = await Promise.all([
      realpathWithoutArchiveLock(root),
      realpathWithoutArchiveLock(filePath)
    ])
    // Native relative compares Windows path case the same way as the store path parser.
    return relative(join(realRoot, entry.uploadId, entry.name), realFile) === ''
  } catch {
    // If membership is uncertain, ordinary attachment intake will take a snapshot instead.
    return false
  }
}
