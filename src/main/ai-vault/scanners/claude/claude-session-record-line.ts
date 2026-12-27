import { readJsonObjectMembers } from '../../parsing/session-json-object'
import { asRecord } from '../../parsing/session-record-fields'
import {
  CLAUDE_SYNTHETIC_METADATA_FIELDS,
  CLAUDE_SYNTHETIC_MODEL,
  CLAUDE_SYNTHETIC_PRESENCE_FIELDS
} from '#shared/agent-hook-listener/providers/claude/transcripts/claude-synthetic-message'

// Every top-level field consumeClaudeSessionRecord reads; keep in sync when it reads another.
const CLAUDE_RECORD_FIELDS: ReadonlySet<string> = new Set([
  'type',
  'sessionId',
  'timestamp',
  'cwd',
  'gitBranch',
  'customTitle',
  'aiTitle',
  'agentName',
  'operation',
  'content',
  'lastPrompt',
  'isMeta',
  'requestId',
  'message',
  'forkedFrom',
  'accountUuid',
  ...CLAUDE_SYNTHETIC_METADATA_FIELDS
])

// Tool results and attachments can parse to ~20x their size; listing never reads them (#42921).
export function readClaudeSessionRecordLine(line: string): Record<string, unknown> | null {
  const members = readJsonObjectMembers(line, CLAUDE_RECORD_FIELDS)
  if (!members) {
    return null
  }
  const record: Record<string, unknown> = {}
  try {
    for (const [key, raw] of members) {
      if (key !== 'message' && !CLAUDE_SYNTHETIC_METADATA_FIELDS.has(key)) {
        record[key] = JSON.parse(raw)
      }
    }
    const message = members.get('message')
    // Other record types, such as api-request-blob, carry whole API requests here.
    if (message !== undefined && (record.type === 'user' || record.type === 'assistant')) {
      record.message = JSON.parse(message)
    }
    // Only `<synthetic>` assistant rows need error/command flags; avoid parsing large payloads on ordinary rows.
    if (record.type === 'assistant' && asRecord(record.message)?.model === CLAUDE_SYNTHETIC_MODEL) {
      for (const key of CLAUDE_SYNTHETIC_METADATA_FIELDS) {
        const raw = members.get(key)
        if (raw !== undefined) {
          record[key] = CLAUDE_SYNTHETIC_PRESENCE_FIELDS.has(key)
            ? raw !== 'null'
              ? true
              : null
            : raw.length > 256
              ? true
              : JSON.parse(raw)
        }
      }
    }
  } catch {
    return null
  }
  return record
}
