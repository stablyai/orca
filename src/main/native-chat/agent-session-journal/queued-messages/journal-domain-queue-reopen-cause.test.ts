import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AgentMessageSource } from '#shared/agent-session/journal/agent-session-message-source'
import Database from '../../../sqlite/sync-database'
import { runJournalTransaction } from '../database/journal-database'
import { readJournalDomainQueuePauseContext } from './journal-domain-queue-pauses'
import { writeJournalDomainQueueReopenMark } from './journal-domain-queue-reopen-mark'
import { insertJournalDomainQueueRow } from '../journal-domain-queue-rows'
import { applyJournalDomainControlCommand } from '../writing/journal-domain-control-command'
import { migrateJournalDomainSchema } from '../database/journal-domain-schema'
import { queuePauseHolding } from './queued-message-pause'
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
    ['mail', ['own', 'connector', 'internal', 'automation']],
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

describe('queue-resume onlyRestarted', () => {
  const queueCard = (
    sessionTarget: { sessionId: string; epoch: string },
    messageId: string,
    queuedAt: number,
    options?: { from?: AgentMessageSource; unattended?: boolean }
  ) =>
    insertJournalDomainQueueRow(db, sessionTarget, {
      messageId,
      position: queuedAt,
      body: {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: messageId }],
        ...(options?.from ? { from: options.from } : {})
      },
      fingerprint: '',
      state: 'waiting',
      holdReason: null,
      returnedReason: null,
      returnedRejection: null,
      consumedAs: null,
      queuedAt: { epoch: sessionTarget.epoch, sequence: queuedAt },
      ...(options?.unattended !== undefined ? { unattended: options.unattended } : {})
    })

  const releaseRestart = (sessionTarget = target) =>
    runJournalTransaction(db, () =>
      applyJournalDomainControlCommand(
        db,
        sessionTarget,
        { kind: 'queue-resume', fence: 1, onlyRestarted: true },
        {},
        100
      )
    )

  it('writes nothing when only a close or lost-conversation hold remains', () => {
    const seat = { sessionId: 'bot-group-member-1', epoch: 'e' }
    db.prepare(
      `INSERT INTO journal_chat_state(workspace_id,session_id,epoch,last_sequence,highest_fence)
       VALUES('workspace',?,'e',10,1)`
    ).run(seat.sessionId)
    queueCard(target, 'mail-close', 3, { from: MAIL, unattended: true })
    queueCard(seat, 'mail-seat', 3, { from: MAIL, unattended: true })
    runJournalTransaction(db, () => {
      writeJournalDomainQueueReopenMark(db, target, 8, 8, 'close')
      writeJournalDomainQueueReopenMark(db, seat, 8, 8, 'close')
    })

    for (const sessionTarget of [target, seat]) {
      const commit = releaseRestart(sessionTarget)
      expect(commit.coordinates).toEqual([])
      expect(commit.inputChanged).toBe(false)
      expect(commit.cursor.sequence).toBe(10)
    }

    queueCard(seat, 'own-lost', 9, { unattended: false })
    runJournalTransaction(db, () =>
      writeJournalDomainQueueReopenMark(db, seat, 10, 10, 'lost-conversation')
    )
    const lostCommit = releaseRestart(seat)
    expect(lostCommit.coordinates).toEqual([])
    expect(lostCommit.inputChanged).toBe(false)
    expect(lostCommit.cursor.sequence).toBe(10)
  })

  it('releases an unreleased restart above a close hold once, then becomes a no-op', () => {
    queueCard(target, 'before-close', 3, { from: MAIL, unattended: true })
    queueCard(target, 'after-close', 7, { from: MAIL, unattended: true })
    setHead({ reopened: 10, held: 5, released: 0 })

    const first = releaseRestart()
    expect(first.inputChanged).toBe(true)
    expect(first.cursor.sequence).toBe(11)
    expect(restartedSince()).toBe(5)

    const second = releaseRestart()
    expect(second.coordinates).toEqual([])
    expect(second.inputChanged).toBe(false)
    expect(second.cursor.sequence).toBe(11)
  })
})
