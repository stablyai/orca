import { stat } from 'node:fs/promises'
import type { SessionFileCandidate } from '../../ai-vault/session-scanner-types'

const CLAUDE_SESSION_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'

const RECORD_EPOCH_MS = 1740000000000

function recordTimestamp(index: number): string {
  return new Date(RECORD_EPOCH_MS + index * 60_000).toISOString()
}

export function userRecord(
  index: number,
  content: unknown,
  sessionId = CLAUDE_SESSION_ID,
  cwd = '/repo/app'
): string {
  return JSON.stringify({
    type: 'user',
    sessionId,
    timestamp: recordTimestamp(index),
    cwd,
    gitBranch: 'main',
    message: { role: 'user', content }
  })
}

export async function sessionCandidate(
  agent: SessionFileCandidate['agent'],
  path: string,
  codexHome: string | null = null
): Promise<SessionFileCandidate> {
  const fileStat = await stat(path)
  return {
    agent,
    codexHome,
    file: {
      path,
      mtimeMs: fileStat.mtimeMs,
      modifiedAt: fileStat.mtime.toISOString(),
      sizeBytes: fileStat.size,
      dev: fileStat.dev,
      ino: fileStat.ino
    }
  }
}
