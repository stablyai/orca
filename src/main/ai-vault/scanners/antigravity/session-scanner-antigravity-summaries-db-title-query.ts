import { extractString } from '../../../../shared/text/trimmed-string'
import { asRecord } from '../../parsing/session-record-fields'
import { normalizeExplicitTitleText } from '../../parsing/session-scanner-text-normalization'
import {
  boundedConversationIds,
  ID_QUERY_CHUNK,
  MAX_ID_LENGTH,
  SUMMARY_TABLE,
  type OpenedAntigravitySummaryDb
} from './session-scanner-antigravity-summaries-db-query'

const MAX_TITLE_BYTES = 4_096

/** The picker name: a `/resume` rename writes this column and never `conversation_metadata.json`. */
export function queryAntigravitySummaryTitles(
  opened: Pick<OpenedAntigravitySummaryDb, 'db' | 'hasTitle'>,
  conversationIds: readonly string[]
): [string, string][] | null {
  if (!opened.hasTitle) {
    return null
  }
  const ids = boundedConversationIds(conversationIds)
  if (ids.length === 0) {
    return []
  }
  const titles: [string, string][] = []
  for (let start = 0; start < ids.length; start += ID_QUERY_CHUNK) {
    const chunk = ids.slice(start, start + ID_QUERY_CHUNK)
    const query = [
      'SELECT conversation_id, title',
      `FROM ${SUMMARY_TABLE}`,
      `WHERE conversation_id IN (${chunk.map(() => '?').join(', ')})`,
      `AND typeof(title) = 'text' AND octet_length(title) > 0 AND octet_length(title) <= ${MAX_TITLE_BYTES}`
    ].join(' ')
    for (const row of opened.db.prepare(query).iterate(...chunk)) {
      const record = asRecord(row)
      const id = record ? extractString(record.conversation_id) : null
      const rawTitle = record ? extractString(record.title) : null
      const title = rawTitle ? normalizeExplicitTitleText(rawTitle) : null
      if (id && id.length <= MAX_ID_LENGTH && title) {
        titles.push([id, title])
      }
    }
  }
  return titles
}
