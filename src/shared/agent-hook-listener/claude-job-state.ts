import { readFile } from 'node:fs/promises'
import path from 'node:path'

// Claude Code accepts only this shape for continuedInSessionId; it also keeps ids out of path joins.
const CLAUDE_SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function parseRecord(line: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(line)
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? Object.fromEntries(Object.entries(parsed))
      : undefined
  } catch {
    return undefined
  }
}

export function isClaudeSessionId(value: unknown): value is string {
  return typeof value === 'string' && CLAUDE_SESSION_ID.test(value)
}

type JobState = { linkScanPath: unknown; resumeSessionId: unknown }

/** <config>/projects/<cwd slug>/<id>.jsonl → <config>/jobs/<first 8 of id>/state.json, when it is this session's job. */
export async function readJobState(
  transcriptPath: string,
  sessionId: string
): Promise<JobState | undefined> {
  if (!isClaudeSessionId(sessionId)) {
    return undefined
  }
  const configDir = path.dirname(path.dirname(path.dirname(transcriptPath)))
  const statePath = path.join(configDir, 'jobs', sessionId.slice(0, 8), 'state.json')
  let state: Record<string, unknown> | undefined
  try {
    state = parseRecord(await readFile(statePath, 'utf8'))
  } catch {
    return undefined
  }
  return state?.sessionId === sessionId
    ? { linkScanPath: state.linkScanPath, resumeSessionId: state.resumeSessionId }
    : undefined
}
