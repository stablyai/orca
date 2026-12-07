import type { JournalSqlScope } from './journal-sql-scope'

export type JournalPromptContext = {
  epoch: string
  first: { itemId: string; observedAt: number } | null
  compaction: { itemId: string; observedAt: number } | null
}

export function readJournalDomainPromptContext(scope: JournalSqlScope): JournalPromptContext {
  const observed = `CASE WHEN json_valid(payload_json)
    THEN json_extract(payload_json,'$.observedAt') END AS observed_at`
  const first = scope.db
    .prepare(`SELECT item_id,${observed} FROM journal_items INDEXED BY journal_items_status_prompt
      WHERE session_id=? AND epoch=? AND hidden=0 AND root=1 AND prompt=1
      ORDER BY sequence,sequence_index,ordinal LIMIT 1`)
    .get(...scope.prefix)
  const clear = scope.db
    .prepare(`SELECT ordinal FROM journal_items INDEXED BY journal_items_context_clear
      WHERE session_id=? AND epoch=? AND hidden=0 AND root=1 AND context_clear=1
      ORDER BY sequence DESC,sequence_index DESC,ordinal DESC LIMIT 1`)
    .get(...scope.prefix)
  const compaction = scope.db
    .prepare(`SELECT item_id,${observed} FROM journal_items INDEXED BY journal_items_kind
      WHERE session_id=? AND epoch=? AND hidden=0 AND root=1 AND kind='status' AND ordinal>?
      AND (CASE WHEN json_valid(payload_json)
        THEN json_extract(payload_json,'$.body.presentation') END)='compaction'
      ORDER BY ordinal DESC LIMIT 1`)
    .get(...scope.prefix, clear?.ordinal ?? -1)
  const edge = (row: typeof first): JournalPromptContext['first'] => {
    if (!row) {
      return null
    }
    scope.examined(row)
    if (
      typeof row.item_id !== 'string' ||
      typeof row.observed_at !== 'number' ||
      !Number.isSafeInteger(row.observed_at) ||
      row.observed_at < 0
    ) {
      throw new Error('Journal prompt context has an invalid retained edge')
    }
    return { itemId: row.item_id, observedAt: row.observed_at }
  }
  return { epoch: scope.epoch, first: edge(first), compaction: edge(compaction) }
}
