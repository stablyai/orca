import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type Database from '../../../sqlite/sync-database'
import { writeJournalDomainCurrentItem } from '../items/journal-domain-current-item'
import { runJournalTransaction } from './journal-database'
import { startJournalDeferredIndexes } from './journal-deferred-indexes'
import { openJournalDomainDatabase } from './journal-domain-database'

// #64911: a busy Linux box wrote 1.4 TB a day, most of it chat store pages. journal_items_turn_work_position
// cost every new message, tool call and diff about two of them, for one read that does without it.

const CHATS = 20
const SEEDED = 100
const NEW_CALLS = 30
const RETIRED = `CREATE INDEX IF NOT EXISTS journal_items_turn_work_position
  ON journal_items(session_id, epoch, turn_item_id, sequence, sequence_index, ordinal)
  WHERE hidden=0 AND turn_item_id IS NOT NULL AND kind IN ('message','tool-call','diff')`

let directory: string
beforeEach(() => {
  vi.useFakeTimers()
  directory = mkdtempSync(join(tmpdir(), 'journal-deferred-indexes-'))
})
afterEach(() => {
  vi.useRealTimers()
  rmSync(directory, { recursive: true, force: true })
})

function id(value: number): string {
  return `${String(value).padStart(8, '0')}-1111-4222-8333-444455556666`
}

function saveNewCall(db: Database.Database, chat: number, call: number): void {
  const item: AgentJournalRenderItem = {
    itemId: `tool:${id(chat * 1_000 + call)}`,
    revision: 1,
    sequence: call + 1,
    observedAt: 1,
    turnScope: { kind: 'turn', turnItemId: `turn:${id(chat)}` },
    body: {
      kind: 'tool-call',
      name: 'Bash',
      callId: `call-${chat}-${call}`,
      input: { command: `ls ${call}` },
      state: 'running'
    }
  }
  runJournalTransaction(db, () =>
    writeJournalDomainCurrentItem(
      db,
      { sessionId: id(chat), epoch: 'epoch' },
      { item, ordinal: call + 1, hidden: false, ownerFence: 1 }
    )
  )
}

function open(name: string): Database.Database {
  const { db } = openJournalDomainDatabase(join(directory, name))
  db.pragma('wal_autocheckpoint = 0')
  for (let chat = 0; chat < CHATS; chat++) {
    db.prepare(
      `INSERT INTO journal_chat_state(workspace_id,session_id,epoch,last_sequence,highest_fence) VALUES('workspace',?,'epoch',1000,1)`
    ).run(id(chat))
    for (let call = 0; call < SEEDED; call++) {
      saveNewCall(db, chat, call)
    }
  }
  return db
}

function pagesPerNewCall(db: Database.Database): number {
  db.pragma('wal_checkpoint(TRUNCATE)')
  for (let call = SEEDED; call < SEEDED + NEW_CALLS; call++) {
    for (let chat = 0; chat < CHATS; chat++) {
      saveNewCall(db, chat, call)
    }
  }
  const frames = Number(db.prepare('PRAGMA wal_checkpoint(PASSIVE)').get()!.log)
  return frames / (CHATS * NEW_CALLS)
}

it('a new chat store does not pay for the retired index on each new item', () => {
  const current = open('current.db')
  const before = open('before.db')
  before.exec(RETIRED)
  const saved = pagesPerNewCall(before) - pagesPerNewCall(current)
  current.close()
  before.close()
  expect(saved).toBeGreaterThan(1)
})

it('drops the retired index from an existing chat store, only while the writer is idle', () => {
  const db = open('existing.db')
  db.exec(RETIRED)
  const hasRetired = (): boolean =>
    db
      .prepare(`SELECT 1 FROM sqlite_master WHERE name='journal_items_turn_work_position'`)
      .get() !== undefined
  let busy = true
  const stop = startJournalDeferredIndexes(db, () => busy, 10)
  vi.advanceTimersByTime(60_000)
  expect(hasRetired()).toBe(true)
  busy = false
  vi.advanceTimersByTime(10 * 60_000)
  expect(hasRetired()).toBe(false)
  stop()
  db.close()
})
