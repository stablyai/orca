// #49022: item reads look up each item's origin on its first (`made`) event. Guards that lookup: it
// seeks that event by index, so the events SQLite tests stay the same however many came after it.
// The tally is a SQL function SQLite calls for each event it tests, on a database the test opens
// itself over a file the store set up.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import SyncDatabase from '../sqlite/sync-database'
import { BotItemsStore } from './bot-items-store'
import type { BotItemBotActor } from './bot-items-input'

const HOME: BotItemBotActor = { kind: 'bot', botId: 'b1', chatId: 'home' }
const ORIGIN = { rootKey: 'home:u1', kind: 'owner', at: 1, request: 'Build a board' } as const
const directories: string[] = []
afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

it("tests the same events to find an item's origin however many events came after it", () => {
  const lookup = (after: number) => {
    const directory = mkdtempSync(join(tmpdir(), 'bot-items-origins-'))
    directories.push(directory)
    const path = join(directory, 'bot-items.sqlite')
    BotItemsStore.open(path).dispose()
    const db = new SyncDatabase(path)
    // Thousands of one-event writes: no disk sync each, or slow disks time the test out.
    db.pragma('synchronous = OFF')
    let tested = 0
    db.function('tested', () => ((tested += 1), 1))
    const prepare = db.prepare.bind(db)
    db.prepare = (sql: string) =>
      prepare(
        sql.replace(
          /FROM item_events\s+WHERE item_uid/g,
          'FROM item_events WHERE tested() AND item_uid'
        )
      )
    const store = new BotItemsStore(db, false)
    try {
      let at = 1_000
      const uid = store.add(
        {
          ownerBotId: 'b1',
          chatId: 'home',
          source: { kind: 'home', title: null },
          title: 'Ship it',
          status: 'working',
          links: [],
          origin: ORIGIN
        },
        HOME,
        at++
      ).uid
      for (let i = 0; i < after; i++) {
        store.comment(uid, 'More', HOME, [], at++)
      }
      tested = 0
      return { found: store.originsOf([uid])[uid], tested }
    } finally {
      store.dispose()
    }
  }
  expect([lookup(300), lookup(3_000)]).toEqual([
    { found: ORIGIN, tested: 1 },
    { found: ORIGIN, tested: 1 }
  ])
})
