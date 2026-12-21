import { matchesAudioFormat } from './agent-session-audio-format'
import { createHash } from 'node:crypto'
import { lstat, open, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  AGENT_SESSION_ATTACHMENT_MAX_BYTES,
  CODEX_AUDIO_FILE
} from '../../../shared/agent-session/agent-session-attachments'
import { parseAgentSessionAttachmentStorePath } from './agent-session-attachment-references'

// Journal claims also follow typed paths. Bind native input to the original upload across restarts.
function audioOwnerMarker(directory: string, sessionId: string, name: string): string {
  return join(
    directory,
    `.audio-owner-${createHash('sha256')
      .update(JSON.stringify([sessionId, name]))
      .digest('hex')}`
  )
}

export async function markAudioUpload(upload: {
  sessionId: string | null
  uploadDir: string
  name: string
}): Promise<string | undefined> {
  if (!upload.sessionId || !CODEX_AUDIO_FILE.test(upload.name)) {
    return undefined
  }
  const owner = audioOwnerMarker(upload.uploadDir, upload.sessionId, upload.name)
  await writeFile(owner, '', { flag: 'wx' })
  return owner
}

export async function sessionAudioUploadBytes(
  root: string,
  sessionId: string,
  path: string
): Promise<number> {
  const stored = parseAgentSessionAttachmentStorePath(root, path)
  if (
    !stored ||
    !CODEX_AUDIO_FILE.test(stored.name) ||
    path !== join(root, stored.uploadId, stored.name)
  ) {
    return 0
  }
  const dir = join(root, stored.uploadId)
  const marker = await lstat(audioOwnerMarker(dir, sessionId, stored.name)).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') {
        return null
      }
      throw error
    }
  )
  if (
    !marker?.isFile() ||
    (await realpath(path)) !== join(await realpath(root), stored.uploadId, stored.name)
  ) {
    return 0
  }
  const stat = await lstat(path)
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > AGENT_SESSION_ATTACHMENT_MAX_BYTES) {
    return 0
  }
  const file = await open(path, 'r')
  try {
    return (await matchesAudioFormat(file, stat.size, stored.name)) ? stat.size : 0
  } finally {
    await file.close()
  }
}
