import type SyncDatabase from '../../../main/sqlite/sync-database'
import type { KnowledgeRecord } from '../../../shared/knowledge/knowledge-record'
import type { KnowledgeQuery } from '../../../shared/knowledge/knowledge-query'
import { knowledgeDigest } from './knowledge-record-codec'

const STOPWORDS = new Set(
  'a an and are as at be by for from in is it of on or that the to was with'.split(' ')
)

function normalized(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').normalize('NFC')
}

function reconcile(db: SyncDatabase, table: string, records: readonly KnowledgeRecord[]): void {
  db.exec(
    `CREATE VIRTUAL TABLE IF NOT EXISTS ${table} USING fts5(title, aliases, body, id UNINDEXED, hash UNINDEXED, tokenize="porter unicode61 remove_diacritics 2")`
  )
  const current = new Map(records.map((record) => [record.metadata.id, record]))
  const changed = new Set(current.keys())
  db.exec('BEGIN IMMEDIATE')
  try {
    for (const previous of db.prepare(`SELECT rowid,id,hash FROM ${table}`).all()) {
      if (typeof previous.id !== 'string' || typeof previous.hash !== 'string') {
        throw new Error('Knowledge keyword projection is invalid; rebuild its scoped projection')
      }
      const record = current.get(previous.id)
      if (record?.hash === previous.hash) {
        changed.delete(previous.id)
      } else {
        db.prepare(`DELETE FROM ${table} WHERE rowid=?`).run(previous.rowid)
      }
    }
    const insert = db.prepare(`INSERT INTO ${table}(title,aliases,body,id,hash) VALUES (?,?,?,?,?)`)
    for (const id of changed) {
      const record = current.get(id)!
      insert.run(
        normalized(record.metadata.title),
        normalized((record.metadata.aliases ?? []).join('\n')),
        normalized(record.body),
        id,
        record.hash
      )
    }
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

export function verifyKnowledgeKeywordProjection(
  db: SyncDatabase,
  partitionKey: string,
  records: readonly KnowledgeRecord[]
): Map<string, string> {
  const table = `knowledge_fts_${knowledgeDigest(partitionKey)}`
  reconcile(db, table, records)
  const indexed = new Map<string, string>()
  for (const row of db.prepare(`SELECT id,hash FROM ${table}`).all()) {
    if (typeof row.id !== 'string' || typeof row.hash !== 'string' || indexed.has(row.id)) {
      throw new Error('Knowledge keyword projection contains an invalid or duplicate identity')
    }
    indexed.set(row.id, row.hash)
  }
  return indexed
}

export function searchKnowledgeKeywords(
  db: SyncDatabase,
  partitionKey: string,
  records: readonly KnowledgeRecord[],
  query: Pick<Extract<KnowledgeQuery, { operation: 'grep' }>, 'query' | 'mode' | 'offset'>
): { record: KnowledgeRecord; score: number; snippet: string; matchLocated: boolean }[] {
  const tokens = normalized(query.query).match(/[\p{L}\p{N}_]+/gu) ?? []
  if (!tokens.length || tokens.length > 64 || query.offset > 500) {
    throw new Error(
      'Knowledge keyword search requires 1–64 tokens and an offset no greater than 500'
    )
  }
  const table = `knowledge_fts_${knowledgeDigest(partitionKey)}`
  reconcile(db, table, records)
  const quoted = tokens.map((token) => `"${token}"`)
  const run = (expression: string) =>
    db
      .prepare(
        `SELECT id, bm25(${table},8.0,6.0,1.0,0.0,0.0) AS score, snippet(${table},2,char(1),char(2),'…',64) AS snippet FROM ${table} WHERE ${table} MATCH ? ORDER BY score,id`
      )
      .all(expression)
  let results = run(
    query.mode === 'phrase'
      ? `"${tokens.join(' ')}"`
      : quoted.join(query.mode === 'any' ? ' OR ' : ' AND ')
  )
  if (results.length === 0 && query.mode === 'default') {
    const fallback = quoted.filter((_token, index) => !STOPWORDS.has(tokens[index]!.toLowerCase()))
    if (fallback.length) {
      results = run(fallback.join(' OR '))
    }
  }
  const selected = new Map(records.map((record) => [record.metadata.id, record]))
  return results.flatMap((hit) => {
    if (
      typeof hit.id !== 'string' ||
      typeof hit.score !== 'number' ||
      typeof hit.snippet !== 'string'
    ) {
      throw new Error('Knowledge keyword projection returned an invalid row')
    }
    const record = selected.get(hit.id)
    return record
      ? [
          {
            record,
            score: -hit.score,
            snippet: hit.snippet.replaceAll('\u0001', '').replaceAll('\u0002', '').slice(0, 480),
            matchLocated: hit.snippet.includes('\u0001')
          }
        ]
      : []
  })
}
