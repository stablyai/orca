import type { SQLInputValue } from 'node:sqlite'
import type SyncDatabase from '../../../main/sqlite/sync-database'
import type { KnowledgeRecord } from '../../../shared/knowledge/knowledge-record'
import {
  KNOWLEDGE_TIME_FIELDS,
  knowledgeDateInterval,
  knowledgeTimeBounds,
  type KnowledgeTimeFilter
} from '../../../shared/knowledge/knowledge-temporal'
import { knowledgeRecordDate } from './knowledge-temporal'
import { knowledgeDigest } from './knowledge-record-codec'

const TABLES = [
  'knowledge_temporal_records',
  'knowledge_temporal_dates',
  'knowledge_temporal_entities'
] as const
const projectionHash = (record: KnowledgeRecord) =>
  knowledgeDigest(
    JSON.stringify([
      record.hash,
      record.metadata.entities,
      record.metadata.owner,
      record.metadata.from,
      record.metadata.to,
      record.metadata.source_page
    ])
  )

export function reconcileKnowledgeDates(
  db: SyncDatabase,
  partition: string,
  records: readonly KnowledgeRecord[]
): void {
  db.exec('BEGIN IMMEDIATE')
  try {
    const present = db
      .prepare("SELECT count(*) AS total FROM sqlite_master WHERE type='table' AND name IN (?,?,?)")
      .get(...TABLES)
    if (present?.total !== TABLES.length) {
      for (const table of TABLES) {
        db.exec(`DROP TABLE IF EXISTS ${table}`)
      }
      db.exec(`CREATE TABLE knowledge_temporal_records (partition TEXT NOT NULL,id TEXT NOT NULL,hash TEXT NOT NULL,PRIMARY KEY(partition,id));
        CREATE TABLE knowledge_temporal_dates (partition TEXT NOT NULL,id TEXT NOT NULL,field TEXT NOT NULL,value TEXT NOT NULL,start_ms INTEGER NOT NULL,end_ms INTEGER NOT NULL,PRIMARY KEY(partition,id,field));
        CREATE INDEX knowledge_temporal_range ON knowledge_temporal_dates(partition,field,start_ms,id);
        CREATE TABLE knowledge_temporal_entities (partition TEXT NOT NULL,id TEXT NOT NULL,entity TEXT NOT NULL,PRIMARY KEY(partition,id,entity));
        CREATE INDEX knowledge_temporal_entity ON knowledge_temporal_entities(partition,entity,id);`)
    }
    const wanted = new Map(records.map((record) => [record.metadata.id, record]))
    for (const prior of db
      .prepare('SELECT id,hash FROM knowledge_temporal_records WHERE partition=?')
      .all(partition)) {
      if (typeof prior.id !== 'string') {
        throw new Error('Knowledge temporal projection has an invalid identity')
      }
      const current = wanted.get(prior.id)
      if (current && prior.hash === projectionHash(current)) {
        wanted.delete(prior.id)
        continue
      }
      for (const table of TABLES) {
        db.prepare(`DELETE FROM ${table} WHERE partition=? AND id=?`).run(partition, prior.id)
      }
    }
    for (const record of wanted.values()) {
      const m = record.metadata
      db.prepare('INSERT INTO knowledge_temporal_records VALUES (?,?,?)').run(
        partition,
        m.id,
        projectionHash(record)
      )
      for (const field of KNOWLEDGE_TIME_FIELDS) {
        const value = knowledgeRecordDate(record, field)
        if (!value) {
          continue
        }
        const span = knowledgeDateInterval(value)
        db.prepare('INSERT INTO knowledge_temporal_dates VALUES (?,?,?,?,?,?)').run(
          partition,
          m.id,
          field,
          value,
          span.start,
          span.end
        )
      }
      for (const entity of new Set([
        m.id,
        ...(m.entities ?? []),
        m.owner,
        m.from,
        m.to,
        m.source_page
      ])) {
        if (entity) {
          db.prepare('INSERT INTO knowledge_temporal_entities VALUES (?,?,?)').run(
            partition,
            m.id,
            entity
          )
        }
      }
    }
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

export function knowledgeTemporalIds(
  db: SyncDatabase,
  partition: string,
  input: KnowledgeTimeFilter & { entity?: string; order?: 'asc' | 'desc'; group?: 'source' }
): string[] {
  const span = knowledgeTimeBounds(input)
  const values: SQLInputValue[] = [partition]
  if (input.group) {
    return db
      .prepare(
        'SELECT id FROM knowledge_temporal_entities WHERE partition=? AND entity=? ORDER BY id'
      )
      .all(partition, input.entity!)
      .map((row) => {
        if (typeof row.id !== 'string') {
          throw new Error('Knowledge temporal projection has an invalid identity')
        }
        return row.id
      })
  }
  values.push(input.timeField ?? 'occurred_at')
  const where = ['d.partition=?', 'd.field=?']
  if (span.start !== null) {
    where.push('d.end_ms>=?')
    values.push(span.start)
  }
  if (span.end !== null) {
    where.push('d.start_ms<=?')
    values.push(span.end)
  }
  if (input.entity) {
    where.push(
      'EXISTS (SELECT 1 FROM knowledge_temporal_entities e WHERE e.partition=d.partition AND e.id=d.id AND e.entity=?)'
    )
    values.push(input.entity)
  }
  return db
    .prepare(
      `SELECT d.id FROM knowledge_temporal_dates d WHERE ${where.join(' AND ')} ORDER BY d.start_ms ${input.order === 'asc' ? 'ASC' : 'DESC'}, d.id`
    )
    .all(...values)
    .map((row) => {
      if (typeof row.id !== 'string') {
        throw new Error('Knowledge temporal projection has an invalid identity')
      }
      return row.id
    })
}
