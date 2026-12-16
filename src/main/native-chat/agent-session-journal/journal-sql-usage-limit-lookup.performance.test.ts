import { expect, it, vi } from 'vitest'
import Database from '../../sqlite/sync-database'
import { migrateJournalDomainSchema } from './journal-domain-schema'
import { JournalSqlScope } from './journal-sql-scope'
import { readTerminalUsageLimitStatus } from './journal-sql-usage-limit-lookup'

it('seeks past a refusal while checking later rows in the same commit', () => {
  const db = new Database(':memory:')
  try {
    migrateJournalDomainSchema(db)
    db.exec(`WITH rows(id, ordinal, sequence, sequence_index, turn_id, root, kind, payload) AS (
      VALUES ('preceding-work',1,2,0,'turn',1,'message','{}'),
             ('refusal',2,2,1,'turn',1,'status','{"observedAt":123,"body":{"failure":{"kind":"usageLimitReached"}}}'),
             ('later-work',3,2,2,'other-turn',0,'tool-call','{}')
    )
    INSERT INTO journal_items(
      session_id, epoch, item_id, ordinal, revision, sequence, sequence_index, owner_fence,
      turn_item_id, root, kind, payload_json
    )
    SELECT 'chat','epoch',id,ordinal,1,sequence,sequence_index,1,turn_id,root,kind,payload FROM rows`)
    const scope = new JournalSqlScope(db, 'chat', 'epoch')
    const prepare = vi.spyOn(db, 'prepare')
    expect(readTerminalUsageLimitStatus(scope, 'turn')).toEqual({ observedAt: 123 })
    const sql = prepare.mock.calls
      .map(([query]) => query)
      .find((query) => query.includes('WITH refusal'))
    prepare.mockRestore()

    const plan = db
      .prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .all('chat', 'epoch', 'turn', 'chat', 'epoch', 'turn')
      .map((row) => row.detail)
    expect(plan).toContain(
      'SEARCH work USING INDEX journal_items_visible_position (session_id=? AND epoch=? AND sequence>?)'
    )

    db.exec("UPDATE journal_items SET turn_item_id='turn' WHERE item_id='later-work'")
    expect(readTerminalUsageLimitStatus(scope, 'turn')).toBeNull()
  } finally {
    db.close()
  }
})
