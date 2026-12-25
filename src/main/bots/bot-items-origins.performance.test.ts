// #49022: an item's origin is on its first event, found by one index seek per item, so later comments
// never grow the read; a `MIN(id) … GROUP BY item_uid` over all the items read every event of each.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import SyncDatabase from '../sqlite/sync-database'
import { BOT_ITEM_MADE_FACTS_SQL } from './bot-items-made-facts'
import { BotItemsStore } from './bot-items-store'

it('seeks each made event by index', () => {
  const directory = mkdtempSync(join(tmpdir(), 'bot-items-origins-'))
  try {
    const path = join(directory, 'bot-items.sqlite')
    BotItemsStore.open(path).dispose()
    const db = new SyncDatabase(path)
    const plan = db
      .prepare(`EXPLAIN QUERY PLAN ${BOT_ITEM_MADE_FACTS_SQL}`)
      .all('[]')
      .map((row) => String(row.detail).replace(/ \d+$/, ''))
    db.close()
    expect(plan.filter((line) => !line.includes('VIRTUAL TABLE'))).toEqual([
      'SEARCH item_events USING INTEGER PRIMARY KEY (rowid=?)',
      'LIST SUBQUERY',
      'CORRELATED SCALAR SUBQUERY',
      'SEARCH item_events USING COVERING INDEX idx_item_events_item (item_uid=?)'
    ])
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
