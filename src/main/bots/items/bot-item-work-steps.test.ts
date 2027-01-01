import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import SyncDatabase from '../../sqlite/sync-database'
import type { BotItemBotActor } from './bot-items-input'
import { BotItemsStore } from './bot-items-store'

const BOT: BotItemBotActor = { kind: 'bot', botId: 'bot', chatId: 'home' }
const WORKER = { kind: 'dispatch', ref: 'ctx_1' } as const
const OTHER_WORKER = { kind: 'dispatch', ref: 'ctx_2' } as const

let dir: string
let path: string
let store: BotItemsStore
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-item-work-steps-'))
  path = join(dir, 'bot-items.sqlite')
  store = BotItemsStore.open(path)
})
afterEach(() => {
  store.dispose()
  rmSync(dir, { recursive: true, force: true })
})

function addItem(title: string): string {
  return store.add(
    {
      ownerBotId: BOT.botId,
      chatId: BOT.chatId,
      source: { kind: 'home', title: null },
      title,
      status: 'working',
      links: []
    },
    BOT
  ).uid
}

const showSteps = (from: BotItemsStore, uid: string) =>
  from.ownerShowRows({
    ref: uid,
    newest: true,
    before: 0,
    after: 0,
    limit: 50,
    recentLimit: 10,
    viewer: 'owner',
    eventsOnly: false
  }).workSteps

it('keeps each step an item and its agents took, by item and by agent, across a reopen', () => {
  const uid = addItem('Strip')
  const other = addItem('Other')
  const before = store.get(uid)
  const reading = store.addWorkStep({
    itemUid: uid,
    agent: WORKER,
    text: 'Reading',
    status: 'working',
    at: 100
  })
  const planned = store.addWorkStep({
    itemUid: uid,
    agent: null,
    text: 'Ship it',
    status: 'planned',
    at: 110
  })
  const drawing = store.addWorkStep({
    itemUid: uid,
    agent: OTHER_WORKER,
    text: 'Drawing',
    status: 'working',
    at: 120
  })
  const elsewhere = store.addWorkStep({
    itemUid: other,
    agent: WORKER,
    text: 'Writing',
    status: 'working',
    at: 130
  })
  expect(store.endWorkStep(reading, 'failed', 130)).toBe(true)
  // Its first end stands.
  expect(store.endWorkStep(reading, 'completed', 999)).toBe(false)
  // Steps are no change the owner has to see.
  expect(store.get(uid)).toEqual(before)

  store.dispose()
  store = BotItemsStore.open(path)
  const read = {
    id: reading,
    agent: WORKER,
    text: 'Reading',
    status: 'failed',
    startedAt: 100,
    endedAt: 130
  }
  expect(store.itemWorkSteps(uid)).toEqual([
    read,
    {
      id: planned,
      agent: null,
      text: 'Ship it',
      status: 'planned',
      startedAt: null,
      endedAt: null
    },
    {
      id: drawing,
      agent: OTHER_WORKER,
      text: 'Drawing',
      status: 'working',
      startedAt: 120,
      endedAt: null
    }
  ])
  expect(store.agentWorkSteps(WORKER)).toEqual([
    { ...read, itemUid: uid },
    {
      id: elsewhere,
      agent: WORKER,
      text: 'Writing',
      status: 'working',
      startedAt: 130,
      endedAt: null,
      itemUid: other
    }
  ])
  expect(showSteps(store, uid)).toEqual(store.itemWorkSteps(uid))
})

it('refuses a step for an item that is not there', () => {
  expect(() =>
    store.addWorkStep({ itemUid: 'gone', agent: null, text: 'x', status: 'working', at: 1 })
  ).toThrow('No such item.')
})

it('shows items of a file the previous release made, before and after this one writes it', () => {
  const uid = addItem('Kept')
  store.dispose()
  const db = new SyncDatabase(path)
  db.exec('DROP TABLE item_work_steps')
  db.close()

  // Display reads may open the file before the writer has made the table.
  const reader = BotItemsStore.openReadOnly(path)!
  try {
    expect(showSteps(reader, uid)).toEqual([])
    expect(reader.agentWorkSteps(WORKER)).toEqual([])
  } finally {
    reader.dispose()
  }

  store = BotItemsStore.open(path)
  store.addWorkStep({ itemUid: uid, agent: null, text: 'First', status: 'working', at: 1 })
  expect(store.itemWorkSteps(uid)).toHaveLength(1)
})
