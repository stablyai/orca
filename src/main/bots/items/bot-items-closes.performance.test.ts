// #49868: the journal looks up each close it writes by its item and close time; a close reads whom
// its item was added for from the item's first event. Guards both lookups: each seeks by index, so
// the events SQLite tests stay the same however many came after. Each tally is a SQL function SQLite
// calls for each event it tests, on a database the test opens itself over a file the store set up.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import SyncDatabase from '../../sqlite/sync-database'
import { BotItemsStore } from './bot-items-store'
import type { BotItemBotActor } from '../bot-items-input'

const HOME: BotItemBotActor = { kind: 'bot', botId: 'b1', chatId: 'home' }
const directories: string[] = []
afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

it('tests the same events to find a close, and whom its item was for, however many came after', () => {
  const lookup = (after: number) => {
    const directory = mkdtempSync(join(tmpdir(), 'bot-items-closes-'))
    directories.push(directory)
    const path = join(directory, 'bot-items.sqlite')
    BotItemsStore.open(path).dispose()
    const db = new SyncDatabase(path)
    // Thousands of one-event writes: no disk sync each, or slow disks time the test out.
    db.pragma('synchronous = OFF')
    let tested = 0
    let madeTested = 0
    db.function('tested', () => ((tested += 1), 1))
    db.function('made_tested', () => ((madeTested += 1), 1))
    const prepare = db.prepare.bind(db)
    const status = "kind = 'status'"
    const made = "kind = 'made'"
    db.prepare = (sql: string) =>
      prepare(
        sql
          .replaceAll(status, `tested() AND ${status}`)
          .replaceAll(made, `made_tested() AND ${made}`)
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
          actsFor: [{ kind: 'owner' }]
        },
        HOME,
        at++
      ).uid
      const closedAt = at++
      store.close(uid, 'done', undefined, HOME, [{ kind: 'owner' }], closedAt)
      for (let i = 0; i < after; i++) {
        store.comment(uid, 'More', HOME, [], at++)
      }
      tested = 0
      madeTested = 0
      const found = store.closes([{ uid, closedAt }])[uid]?.actsFor
      return { found, tested, madeFor: store.madeActsFor(uid), madeTested }
    } finally {
      store.dispose()
    }
  }
  const flat = {
    found: [{ kind: 'owner' }],
    tested: 1,
    madeFor: [{ kind: 'owner' }],
    madeTested: 1
  }
  expect([lookup(300), lookup(3_000)]).toEqual([flat, flat])
})
