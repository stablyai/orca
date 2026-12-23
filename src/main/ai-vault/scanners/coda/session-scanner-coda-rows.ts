import type SyncDatabase from '../../../sqlite/sync-database'
import { asRecord } from '../../parsing/session-record-fields'
import { extractString } from '../../../../shared/text/trimmed-string'

/** Coda's assistant rows carry a JSON block array; user rows carry plain text. */
export function codaRowText(role: string, content: string): string {
  if (role === 'assistant') {
    try {
      const parsed: unknown = JSON.parse(content)
      if (Array.isArray(parsed)) {
        const parts: string[] = []
        for (const block of parsed) {
          const record = asRecord(block)
          if (!record) {
            continue
          }
          if (record.type === 'text' && typeof record.text === 'string') {
            parts.push(record.text)
          } else if (record.type === 'tool-call' && typeof record.toolName === 'string') {
            parts.push(`[tool: ${record.toolName}]`)
          }
        }
        return parts.join('\n')
      }
    } catch {
      // Fall through to the plain-text row below.
    }
  }
  return content
}

export type CodaMessageRow = {
  id: string
  role: string
  content: string
  created_at: number
  application_position: number
}

export function toCodaMessageRow(row: Record<string, unknown>): CodaMessageRow | null {
  const id = extractString(row.id)
  const role = extractString(row.role)
  if (!id || !role || typeof row.content !== 'string') {
    return null
  }
  return {
    id,
    role,
    content: row.content,
    created_at: typeof row.created_at === 'number' ? row.created_at : 0,
    application_position:
      typeof row.application_position === 'number' ? row.application_position : 0
  }
}

export function readCodaRows(
  db: SyncDatabase,
  sql: string,
  bind: readonly (string | number)[]
): CodaMessageRow[] {
  const rows = db.prepare(sql).all(...bind)
  const narrowed: CodaMessageRow[] = []
  for (const row of rows) {
    const record = asRecord(row)
    const messageRow = record ? toCodaMessageRow(record) : null
    if (messageRow) {
      narrowed.push(messageRow)
    }
  }
  return narrowed
}
