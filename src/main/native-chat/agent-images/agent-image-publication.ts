import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { renameFileWithWindowsRetryAsync } from '../../../shared/file-write/windows-retry-file-operations'
import {
  AGENT_SESSION_ATTACHMENT_PART_FILE,
  fittedAttachmentUploadId
} from '../agent-session-attachments/agent-session-attachment-references'
import { removeQuietly } from '../agent-session-attachments/agent-session-attachment-store'

/** The host owns publication so terminating a decoder cannot abandon its staging file. */
export async function publishAgentImage(
  result: { path: string; bytes: Uint8Array },
  signal?: AbortSignal
): Promise<string> {
  signal?.throwIfAborted()
  const directory = dirname(result.path)
  // The store can sweep an abandoned part directory without touching a claimed original.
  const stagingDirectory = join(dirname(directory), fittedAttachmentUploadId(randomUUID()))
  await mkdir(stagingDirectory, { recursive: true })
  const staging = join(stagingDirectory, AGENT_SESSION_ATTACHMENT_PART_FILE)
  try {
    await writeFile(staging, result.bytes, { flag: 'wx', signal })
    signal?.throwIfAborted()
    await mkdir(directory, { recursive: true })
    await renameFileWithWindowsRetryAsync(staging, result.path, () => signal?.aborted !== true)
    signal?.throwIfAborted()
  } finally {
    await removeQuietly(stagingDirectory)
  }
  return result.path
}
