import { extractString } from '../../../../shared/text/trimmed-string'
import { asRecord } from '../../parsing/session-record-fields'
import { normalizeExplicitTitleText } from '../../parsing/session-scanner-text-normalization'
import type { OpenedAntigravitySummaryDb } from './session-scanner-antigravity-summaries-db-query'

const SUMMARY_TABLE = 'conversation_summaries'
const MAX_ID_LENGTH = 512
const MAX_TITLE_BYTES = 4_096
const ID_QUERY_CHUNK = 200

/** The picker name: a `/resume` rename writes this column and never `conversation_metadata.json`. */
export function queryAntigravitySummaryTitles(
  opened: Pick<OpenedAntigravitySummaryDb, 'db' | 'hasTitle'>,
  conversationIds: readonly string[]
): [string, string][] {
  const requested = new Set<string>()
  for (const rawId of conversationIds) {
    const id = extractString(rawId)
    if (id && id.length <= MAX_ID_LENGTH) {
      requested.add(id)
    }
  }
  const ids = [...requested]
  if (!opened.hasTitle || ids.length === 0) {
    return []
  }
  const titles: [string, string][] = []
  for (let start = 0; start < ids.length; start += ID_QUERY_CHUNK) {
    const chunk = ids.slice(start, start + ID_QUERY_CHUNK)
    const query = [
      `SELECT conversation_id, CASE WHEN typeof(title) = 'text' AND octet_length(title) <= ${MAX_TITLE_BYTES} THEN title ELSE NULL END AS title`,
      `FROM ${SUMMARY_TABLE}`,
      `WHERE conversation_id IN (${chunk.map(() => '?').join(', ')})`
    ].join(' ')
    for (const row of opened.db.prepare(query).iterate(...chunk)) {
      const record = asRecord(row)
      const id = record ? extractString(record.conversation_id) : null
      const rawTitle = record ? extractString(record.title) : null
      const title = rawTitle ? normalizeExplicitTitleText(rawTitle) : ''
      if (id && id.length <= MAX_ID_LENGTH && title) {
        titles.push([id, title])
      }
    }
  }
  return titles
}
