import { open, type FileHandle } from 'node:fs/promises'
import type { ClaudeSession } from '../structured/claude-structured-session-state'
import { claudeRecord } from '../structured/journal/claude-structured-item-translation'
import { isSafeClaudeSessionId } from './claude-at-rest-history'
import { resolveAdmittedClaudeTranscriptPath } from './claude-at-rest-history-resolve'

const READ_BYTES = 64 * 1024

function lastAiTitle(chunk: string): string | null {
  for (const line of chunk.split('\n').toReversed()) {
    if (!line.includes('"ai-title"')) {
      continue
    }
    try {
      const row = claudeRecord(JSON.parse(line))
      if (row?.type === 'ai-title' && typeof row.aiTitle === 'string' && row.aiTitle.trim()) {
        return row.aiTitle
      }
    } catch {
      // The window's edge or a write in progress can cut a line.
    }
  }
  return null
}

async function readWindow(handle: FileHandle, position: number): Promise<string> {
  const { buffer, bytesRead } = await handle.read(
    Buffer.allocUnsafe(READ_BYTES),
    0,
    READ_BYTES,
    position
  )
  return buffer.toString('utf8', 0, bytesRead)
}

/** The title Claude last generated for the session, from its transcript's last or first 64 KB. */
export async function readClaudeOwnTitle(
  session: Pick<ClaudeSession, 'providerSessionId'> & {
    initialization: Pick<ClaudeSession['initialization'], 'claudeConfigDir' | 'cwd'>
  }
): Promise<string | null> {
  const { providerSessionId, initialization } = session
  if (!providerSessionId || !isSafeClaudeSessionId(providerSessionId)) {
    return null
  }
  const resolved = await resolveAdmittedClaudeTranscriptPath(
    initialization.claudeConfigDir,
    providerSessionId,
    initialization.cwd,
    new AbortController().signal
  )
  if (resolved.kind !== 'found') {
    return null
  }
  const handle = await open(resolved.transcriptPath, 'r')
  try {
    const tail = Math.max(0, (await handle.stat()).size - READ_BYTES)
    return (
      lastAiTitle(await readWindow(handle, tail)) ??
      (tail > 0 ? lastAiTitle(await readWindow(handle, 0)) : null)
    )
  } finally {
    await handle.close()
  }
}
