import { open, type FileHandle } from 'node:fs/promises'
import type { ClaudeSession } from '../structured/claude-structured-session-state'
import { claudeRecord } from '../structured/journal/claude-structured-item-translation'
import { isSafeClaudeSessionId } from './claude-at-rest-history'
import { resolveAdmittedClaudeTranscriptPath } from './claude-at-rest-history-resolve'

const READ_BYTES = 64 * 1024

type ClaudeTitles = { custom?: string; ai?: string; copiedAt?: string }

function readTitles(chunk: string, sessionId: string, titles: ClaudeTitles): void {
  for (const line of chunk.split('\n')) {
    if (
      !line.includes('"ai-title"') &&
      !line.includes('"custom-title"') &&
      !line.includes('"forkedFrom"')
    ) {
      continue
    }
    try {
      const row = claudeRecord(JSON.parse(line))
      if (!row || (row.sessionId != null && row.sessionId !== sessionId)) {
        continue
      }
      // Older copies share the last forked message's timestamp with the SDK's title.
      if (claudeRecord(row.forkedFrom) && typeof row.timestamp === 'string') {
        titles.copiedAt = row.timestamp
      }
      if (row.type === 'custom-title' && typeof row.customTitle === 'string') {
        if (row.orcaCopyTitle === true || (titles.copiedAt && row.timestamp === titles.copiedAt)) {
          continue
        }
        titles.custom = row.customTitle.trim()
      } else if (row.type === 'ai-title' && typeof row.aiTitle === 'string' && row.aiTitle.trim()) {
        titles.ai = row.aiTitle
      }
    } catch {
      // The window's edge or a write in progress can cut a line.
    }
  }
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

/** Match History's rename precedence within the first and last 64 KB. */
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
    const titles: ClaudeTitles = {}
    readTitles(await readWindow(handle, 0), providerSessionId, titles)
    if (tail > 0) {
      readTitles(await readWindow(handle, tail), providerSessionId, titles)
    }
    return titles.custom || titles.ai || null
  } finally {
    await handle.close()
  }
}
