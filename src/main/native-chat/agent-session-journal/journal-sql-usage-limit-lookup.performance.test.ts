import { expect, it, vi } from 'vitest'
import Database from '../../sqlite/sync-database'
import { buildJournalDeferredIndexes } from './database/journal-deferred-indexes'
import { JOURNAL_DOMAIN_SCHEMA_001 } from './database/journal-domain-schema-001'
import { migrateJournalDomainSchema } from './journal-domain-schema'
import { JournalSqlScope } from './journal-sql-scope'
import { readTerminalUsageLimitStatus } from './journal-sql-usage-limit-lookup'

function seedRefusal(db: Database) {
  db.exec(`WITH rows(epoch, id, ordinal, sequence_index, turn_id, hidden, kind, payload) AS (
    VALUES ('epoch','refusal',1,1,'turn',0,'status','{"observedAt":123,"body":{"failure":{"kind":"usageLimitReached"}}}'),
           ('epoch','later-work',2,2,'other-turn',0,'tool-call','{}'),
           ('epoch','hidden-work',3,3,'turn',1,'message','{}'),
           ('earlier-epoch','old-work',4,4,'turn',0,'message','{}')
  )
  INSERT INTO journal_items(
    session_id, epoch, item_id, ordinal, revision, sequence, sequence_index, owner_fence,
    turn_item_id, hidden, root, kind, payload_json
  )
  SELECT 'chat',epoch,id,ordinal,1,1000,sequence_index,1,turn_id,hidden,
         CASE WHEN kind='status' THEN 1 ELSE 0 END,kind,payload FROM rows`)
}

function expectCompositeSeek(scope: JournalSqlScope) {
  using prepare = vi.spyOn(scope.db, 'prepare')
  expect(readTerminalUsageLimitStatus(scope, 'turn')).toEqual({ observedAt: 123 })
  const sql = prepare.mock.calls
    .map(([query]) => query)
    .find((query) => query.includes('WITH refusal'))
  const plan = scope.db
    .prepare(`EXPLAIN QUERY PLAN ${sql}`)
    .all('chat', 'epoch', 'turn', 'chat', 'epoch', 'turn')
    .map((row) => row.detail)
  expect(plan).toContain(
    'SEARCH work USING INDEX journal_items_turn_work_position (session_id=? AND epoch=? AND turn_item_id=? AND sequence>?)'
  )
}

it.each([
  { workload: 'preceding same-turn rows', start: 1, turn: 'turn' },
  { workload: 'following other-turn rows', start: 1001, turn: 'other-turn' }
])('seeks by turn and refusal position with $workload', ({ start, turn }) => {
  const db = new Database(':memory:')
  try {
    migrateJournalDomainSchema(db)
    seedRefusal(db)
    db.prepare(`WITH RECURSIVE rows(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM rows WHERE n<128)
      INSERT INTO journal_items(
        session_id, epoch, item_id, ordinal, revision, sequence, sequence_index, owner_fence,
        turn_item_id, kind, payload_json
      )
      SELECT 'chat','epoch','work-'||n,4+n,1,?+n-1,0,1,?,'message','{}' FROM rows`).run(start, turn)
    const scope = new JournalSqlScope(db, 'chat', 'epoch')
    expectCompositeSeek(scope)

    db.exec("UPDATE journal_items SET turn_item_id='turn' WHERE item_id='later-work'")
    expect(readTerminalUsageLimitStatus(scope, 'turn')).toBeNull()
  } finally {
    db.close()
  }
})

it('preserves refusal finality before deferred index creation on upgraded journals', () => {
  const db = new Database(':memory:')
  try {
    db.exec(JOURNAL_DOMAIN_SCHEMA_001)
    db.pragma('user_version = 2')
    seedRefusal(db)
    migrateJournalDomainSchema(db)
    const scope = new JournalSqlScope(db, 'chat', 'epoch')
    const indexExists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name=?")
    expect(indexExists.get('journal_items_turn_work_position')).toBeUndefined()
    expect(indexExists.get('journal_items_usage_limit_status')).toBeUndefined()
    expect(readTerminalUsageLimitStatus(scope, 'turn')).toEqual({ observedAt: 123 })
    db.exec("UPDATE journal_items SET turn_item_id='turn' WHERE item_id='later-work'")
    expect(readTerminalUsageLimitStatus(scope, 'turn')).toBeNull()

    expect(buildJournalDeferredIndexes(db)).toBe(true)
    expect(indexExists.get('journal_items_usage_limit_status')).toBeDefined()
    db.exec("UPDATE journal_items SET turn_item_id='other-turn' WHERE item_id='later-work'")
    expectCompositeSeek(scope)
  } finally {
    db.close()
  }
})
