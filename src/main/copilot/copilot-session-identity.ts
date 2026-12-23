import { extractString } from '../../shared/text/trimmed-string'
import { asRecord } from '../ai-vault/parsing/session-record-fields'

const TRUSTED_FOLDER_RE = /^Folder (.+) has been added to trusted folders\.$/

/** Extract session ID and cwd hints from a Copilot `session.start` or `session.info` record. */
export function extractCopilotSessionRecordIdentity(record: Record<string, unknown>): {
  sessionId?: string
  cwd?: string
  branch?: string
  startTime?: string
} | null {
  const data = asRecord(record.data)
  if (!data) {
    return null
  }
  if (record.type === 'session.start') {
    const context = asRecord(data.context)
    const sessionId = extractString(data.sessionId) ?? undefined
    const startTime = extractString(data.startTime) ?? undefined
    const cwd = (extractString(context?.cwd) ?? extractString(context?.gitRoot)) || undefined
    const branch = extractString(context?.branch) ?? undefined
    return { sessionId, cwd, branch, startTime }
  }
  if (record.type === 'session.info') {
    const message = extractString(data.message)
    const cwd = message?.match(TRUSTED_FOLDER_RE)?.[1]
    return cwd ? { cwd } : null
  }
  return null
}
