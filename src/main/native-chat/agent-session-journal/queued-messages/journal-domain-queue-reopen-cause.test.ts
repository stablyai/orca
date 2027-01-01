import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AgentMessageSource } from '#shared/agent-session/journal/agent-session-message-source'
import Database from '../../../sqlite/sync-database'
import { runJournalTransaction } from '../database/journal-database'
import { readJournalDomainQueuePauseContext } from './journal-domain-queue-pauses'
import { writeJournalDomainQueueReopenMark } from './journal-domain-queue-reopen-mark'
import { migrateJournalDomainSchema } from '../database/journal-domain-schema'
import { applyJournalDomainContextCommand } from '../context-epochs/journal-domain-context-command'
import { queuePauseHolding, queuePauseHoldingInContext } from './queued-message-pause'
import type { JournalQueueReopenCause, JournalReopenFloor } from './queued-message-pause-marks'

const MAIL: AgentMessageSource = {
  kind: 'agent',
  senders: [],
  orchestration: { message: 'mail-notice', mailbox: 'term_b', dispatchId: null, messages: [] }
}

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

describe('a lost conversation hold', () => {
  const pauses = (floor: JournalReopenFloor | null = null) =>
    readJournalDomainQueuePauseContext(db, target, floor, []).pauses
  const mark = (sequence: number, cause: JournalQueueReopenCause) =>
    runJournalTransaction(db, () =>
      writeJournalDomainQueueReopenMark(db, target, sequence, sequence, cause)
    )
  const body = { kind: 'message' as const, role: 'user' as const, blocks: [] }
  const heldBy = (standing: ReturnType<typeof pauses>, queuedAt: number) =>
    Object.entries({
      own: { unattended: false, body },
      connector: { unattended: false, body: { ...body, origin: 'connector' as const } },
      internal: { unattended: true, body },
      automation: { unattended: true, body: { ...body, origin: 'automation-run' as const } },
      mail: { unattended: true, body: { ...body, from: MAIL } }
    }).flatMap(([name, card]) =>
      queuePauseHolding(standing, {
        ...card,
        state: 'waiting',
        holdReason: null,
        queuedAt: { epoch: 'e', sequence: queuedAt }
      })
        ? [name]
        : []
    )

  it.each([
    ['mail', ['own', 'connector', 'internal']],
    ['close', ['own', 'connector', 'internal', 'automation', 'mail']],
    ['restart', ['own', 'connector', 'internal', 'automation', 'mail']]
  ] as const)('keeps every card an earlier %s hold covers', (cause, held) => {
    mark(11, cause)
    const unsaved = pauses({ epoch: 'e', sequence: 0, lost: 14 })
    mark(14, 'lost-conversation')
    for (const standing of [unsaved, pauses()]) {
      expect(heldBy(standing, 5)).toEqual(held)
      expect(heldBy(standing, 12)).toEqual(['own'])
    }
  })

  it.each(['rewind', 'close'] as const)('keeps an event held after clear and %s', (cause) => {
    const write = (operation: Parameters<typeof applyJournalDomainContextCommand>[2]) =>
      runJournalTransaction(db, () => applyJournalDomainContextCommand(db, target, operation, 1))
    const clear = write({
      kind: 'context-clear',
      boundary: { operationId: 'clear-1', afterFence: 1, clearedAt: 1 }
    })
    db.prepare('UPDATE journal_chat_state SET last_sequence=20').run()
    mark(20, cause === 'rewind' ? 'restart' : 'close')
    if (cause === 'rewind') {
      const rewind = write({ kind: 'context-rewind', floor: clear.cursor, fence: 1, items: [] })
      expect(rewind.clear?.sequence).toBeGreaterThan(clear.physicalCursor.sequence + 1)
    }
    const context = readJournalDomainQueuePauseContext(db, target, null, [])
    const sequence = cause === 'rewind' ? clear.physicalCursor.sequence + 1 : 10
    const pause = queuePauseHoldingInContext(context, {
      state: 'waiting',
      holdReason: null,
      unattended: true,
      queuedAt: { epoch: 'e', sequence }
    })
    expect(pause?.reason).toBe('restarted')
  })
})

describe('the restart pause boundary', () => {
  it('keeps only the held part once the restart is released', () => {
    setHead({ reopened: 12, held: 5, released: 12 })
    expect(restartedSince()).toBe(5)
    setHead({ reopened: 12, held: 0, released: 12 })
    expect(restartedSince()).toBeUndefined()
  })

  it('ignores a held boundary above the reopen boundary that an older build left', () => {
    setHead({ reopened: 0, held: 9, released: 0 })
    expect(restartedSince()).toBeUndefined()
  })
})
