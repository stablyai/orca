import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import { runJournalTransaction } from './database/journal-database'
import { applyJournalDomainControlCommand } from './journal-domain-control-command'
import {
  readJournalDomainQueuePauseContext,
  writeJournalDomainQueueReopenMark
} from './journal-domain-queue-pauses'
import { migrateJournalDomainSchema } from './journal-domain-schema'
import type { JournalReopenFloor } from './queued-messages/queued-message-pause-marks'

// A reopen mark records why cards were reopened: a restart's hold may later be released for the
// person, while a close, delete or split Send-all waits for the person whatever happens.
const target = { sessionId: 'chat-1', epoch: 'e' }
let dir: string
let db: Database

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-reopen-cause-'))
  db = new Database(join(dir, 'journal.db'))
  migrateJournalDomainSchema(db)
  db.prepare(
    `INSERT INTO journal_chat_state(workspace_id,session_id,epoch,last_sequence,highest_fence)
     VALUES('workspace','chat-1','e',10,1)`
  ).run()
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

function head() {
  const row = db
    .prepare(`SELECT queue_reopened_sequence AS reopened, queue_held_sequence AS held,
      queue_restart_released_sequence AS released FROM journal_chat_state WHERE session_id=?`)
    .get(target.sessionId)!
  return { reopened: Number(row.reopened), held: Number(row.held), released: Number(row.released) }
}

function reopen(cause: 'restart' | 'close', since?: number) {
  runJournalTransaction(db, () =>
    applyJournalDomainControlCommand(
      db,
      target,
      { kind: 'queue-reopen', fence: 1, cause, ...(since === undefined ? {} : { since }) },
      {},
      1_000
    )
  )
}

function restartedSince(floor: JournalReopenFloor | null = null): number | undefined {
  return readJournalDomainQueuePauseContext(db, target, floor, []).pauses.find(
    (pause) => pause.reason === 'restarted'
  )?.since?.sequence
}

function setHead(values: { reopened: number; held: number; released: number }) {
  db.prepare(`UPDATE journal_chat_state SET queue_reopened_sequence=?, queue_held_sequence=?,
    queue_restart_released_sequence=? WHERE session_id=?`).run(
    values.reopened,
    values.held,
    values.released,
    target.sessionId
  )
}

describe('reopen mark causes', () => {
  it('raises only the reopen boundary for a restart', () => {
    reopen('restart')
    expect(head()).toEqual({ reopened: 11, held: 0, released: 0 })
  })

  it('raises the held boundary too for a close, from its own start', () => {
    reopen('restart')
    reopen('close', 5)
    expect(head()).toEqual({ reopened: 11, held: 5, released: 0 })
  })

  it('raises both boundaries for a split Send-all', () => {
    runJournalTransaction(db, () => writeJournalDomainQueueReopenMark(db, target, 11, 11, 'split'))
    expect(head()).toEqual({ reopened: 11, held: 11, released: 0 })
  })
})

describe('the restart pause boundary', () => {
  it('counts the whole reopen boundary while nothing is released', () => {
    setHead({ reopened: 12, held: 5, released: 0 })
    expect(restartedSince()).toBe(12)
  })

  it('keeps only the held part once the restart is released', () => {
    setHead({ reopened: 12, held: 5, released: 12 })
    expect(restartedSince()).toBe(5)
    setHead({ reopened: 12, held: 0, released: 12 })
    expect(restartedSince()).toBeUndefined()
  })

  it('counts a standing floor in its own parts', () => {
    setHead({ reopened: 12, held: 5, released: 20 })
    expect(restartedSince({ epoch: 'e', sequence: 20, held: 8 })).toBe(8)
    expect(restartedSince({ epoch: 'e', sequence: 30, held: 8 })).toBe(30)
    expect(restartedSince({ epoch: 'older', sequence: 30, held: 25 })).toBe(5)
  })

  it('ignores a held boundary above the reopen boundary that an older build left', () => {
    setHead({ reopened: 0, held: 9, released: 0 })
    expect(restartedSince()).toBeUndefined()
  })
})
