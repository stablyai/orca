import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import type { AgentMessageSource } from '../../../shared/agent-session/journal/agent-session-message-source'
import { runJournalTransaction } from './database/journal-database'
import { applyJournalDomainControlCommand } from './journal-domain-control-command'
import { journalDomainHeldMessageIds } from './journal-domain-edit-leases'
import { readJournalDomainQueuePauseContext } from './journal-domain-queue-pauses'
import { writeJournalDomainQueueClear } from './journal-domain-queue-clear'
import { insertJournalDomainQueueRow, journalDomainQueueRow } from './journal-domain-queue-rows'
import {
  JOURNAL_RESTART_RELEASE_CANDIDATES_SQL,
  JOURNAL_RESTART_RELEASE_LOOP_SQL,
  readJournalDomainRestartReleaseCandidates
} from './journal-domain-restart-release'
import { migrateJournalDomainSchema } from './journal-domain-schema'
import type { JournalWriterOperation } from './journal-writer-command'
import type { JournalReopenFloor } from './queued-messages/queued-message-pause-marks'
import type { QueuedMessageRow } from './queued-messages/queued-message-table'

// A restart's hold goes only when nothing the person must see first still holds: a Stop, a close,
// an edit, a returned card ahead, or a send after an earlier release that never got through.
const target = { sessionId: 'chat-1', epoch: 'e' }
const NOW = 1_800_000_000_000
const MAIL: AgentMessageSource = {
  kind: 'agent',
  senders: [],
  orchestration: { message: 'mail-notice', mailbox: 'term_b', dispatchId: null, messages: [] }
}
let dir: string
let db: Database

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-restart-release-'))
  db = new Database(join(dir, 'journal.db'))
  migrateJournalDomainSchema(db)
  addChat(target.sessionId)
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

function addChat(sessionId: string) {
  db.prepare(
    `INSERT INTO journal_chat_state(workspace_id,session_id,epoch,last_sequence,highest_fence)
     VALUES('workspace',?,'e',10,1)`
  ).run(sessionId)
}

function card(
  messageId: string,
  position: number,
  queuedAt: number,
  extra: Partial<QueuedMessageRow> & { from?: AgentMessageSource } = {},
  chat = target
) {
  const { from, ...rest } = extra
  insertJournalDomainQueueRow(db, chat, {
    messageId,
    position,
    body: {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: messageId }],
      ...(from ? { from } : {})
    },
    fingerprint: '',
    state: 'waiting',
    holdReason: null,
    returnedReason: null,
    returnedRejection: null,
    consumedAs: null,
    queuedAt: { epoch: 'e', sequence: queuedAt },
    deliveryMode: 'queue',
    unattended: from !== undefined,
    ...rest
  })
}

type Control = Parameters<typeof applyJournalDomainControlCommand>[2]

function run(operation: Control, reopenFloor: JournalReopenFloor | null = null) {
  return runJournalTransaction(db, () =>
    applyJournalDomainControlCommand(db, target, operation, { reopenFloor }, NOW)
  ).value
}

function reopen(cause: 'restart' | 'close', since?: number) {
  run({ kind: 'queue-reopen', fence: 1, cause, ...(since === undefined ? {} : { since }) })
}

function release(
  options: Omit<
    Extract<JournalWriterOperation, { kind: 'queue-restart-release' }>,
    'kind' | 'fence'
  > = {},
  floor: JournalReopenFloor | null = null
) {
  return run({ kind: 'queue-restart-release', fence: 1, ...options }, floor)
}

function head() {
  const row = db
    .prepare(`SELECT queue_reopened_sequence AS reopened, queue_restart_released_sequence AS released
      FROM journal_chat_state WHERE session_id=?`)
    .get(target.sessionId)!
  return { reopened: Number(row.reopened), released: Number(row.released) }
}

function restarted(): boolean {
  return readJournalDomainQueuePauseContext(db, target, null, []).pauses.some(
    (pause) => pause.reason === 'restarted'
  )
}

function lease(messageId: string) {
  db.prepare(`INSERT INTO journal_edit_leases(session_id,epoch,owner_id,caller_key,edit_id,message_id,
    card_revision,expires_at) VALUES(?,?,'owner','caller','edit',?,1,?)`).run(
    target.sessionId,
    target.epoch,
    messageId,
    NOW + 60_000
  )
}

/** Whose a send is, as its admission recorded it: the person's own card, mail a person edited (no
 *  sender, the editor's stamp), mail as sent, or a host send such as a continuation. */
type Sent = 'person' | 'edited' | 'mail' | 'host'

/** A current attempt, sent at `submitted` and accepted at `settled` if a number, else refused. */
function attempt(messageId: string, submitted: number, sent: Sent, settled?: number | 'rejected') {
  const body = {
    kind: 'message',
    role: 'user',
    blocks: [],
    ...(sent === 'mail' ? { from: MAIL } : {}),
    ...(sent === 'edited' || sent === 'person' ? { typedBy: { by: 'host' } } : {})
  }
  db.prepare(`INSERT INTO journal_submission_attempts(session_id,epoch,message_id,attempt_sequence,
    attempt_index,current,item_id,ordinal,submitted_at,fingerprint,dispatch_state,payload_json,
    submitted_sequence,accepted_sequence,admitted_personal,admission_body_json,admission_family_id)
    VALUES(?,?,?,?,0,1,?,?,0,'',?,'{}',?,?,?,?,?)`).run(
    target.sessionId,
    target.epoch,
    messageId,
    submitted,
    `item-${messageId}`,
    submitted,
    settled === undefined ? 'pending' : settled === 'rejected' ? 'rejected' : 'accepted',
    submitted,
    typeof settled === 'number' ? settled : null,
    sent === 'person' ? 1 : 0,
    JSON.stringify(body),
    sent === 'host' ? null : messageId
  )
}

describe('the steer downgrade at a restart', () => {
  it('makes only a person’s earlier steer an ordinary message, keeping its revision and edit lease', () => {
    card('earlier', 1, 5, { deliveryMode: 'steer' })
    card('later', 2, 50, { deliveryMode: 'steer' })
    card('mail', 3, 5, { deliveryMode: 'steer', from: MAIL })
    lease('earlier')
    reopen('restart')

    expect(journalDomainQueueRow(db, target, 'earlier')).toMatchObject({
      card: { deliveryMode: 'queue' },
      revision: 1
    })
    expect(journalDomainHeldMessageIds(db, target, NOW)).toEqual(['earlier'])
    expect(journalDomainQueueRow(db, target, 'later')?.card.deliveryMode).toBe('steer')
    expect(journalDomainQueueRow(db, target, 'mail')?.card.deliveryMode).toBe('steer')
  })

  it('leaves a steer sent after the restart to steer, whatever a later release decides', () => {
    card('earlier', 1, 5)
    reopen('restart')
    // Queued at the cursor after the restart's mark, before the agent takes input.
    card('sent-after', 2, head().reopened, { deliveryMode: 'steer' })
    lease('earlier')

    expect(release({ automatic: true })).toEqual({ released: false, refusal: 'editing' })
    expect(journalDomainQueueRow(db, target, 'sent-after')?.card.deliveryMode).toBe('steer')
  })

  it('leaves an earlier card the person sent again after the release to steer', () => {
    card('earlier', 1, 5)
    reopen('restart')
    expect(release({ automatic: true })).toEqual({ released: true })
    // Send while the agent works: the card keeps its queuedAt and becomes a steer.
    db.prepare(`UPDATE journal_queue_cards
      SET payload_json=json_set(payload_json,'$.deliveryMode','steer') WHERE message_id='earlier'`).run()

    expect(release({ onlyUnattended: true })).toEqual({ released: false })
    expect(journalDomainQueueRow(db, target, 'earlier')?.card.deliveryMode).toBe('steer')
  })
})

describe('queue-restart-release', () => {
  it('releases what only a restart held', () => {
    card('a', 1, 5)
    reopen('restart')
    expect(restarted()).toBe(true)

    expect(release({ automatic: true })).toEqual({ released: true })
    expect(head().released).toBeGreaterThan(head().reopened)
    expect(restarted()).toBe(false)
  })

  it('refuses while a close holds a person’s card anywhere, even behind a releasable one', () => {
    card('restart-only', 1, 9)
    card('closed', 2, 5)
    reopen('close', 8)
    reopen('restart')

    expect(release()).toEqual({ released: false, refusal: 'held' })
    expect(head().released).toBe(0)
  })

  it('refuses a card held from before the upgrade', () => {
    card('a', 1, 5)
    db.prepare(
      `UPDATE journal_chat_state SET queue_reopened_sequence=11, queue_held_sequence=11`
    ).run()
    expect(release()).toEqual({ released: false, refusal: 'held' })
  })

  it('finds a held card past the first page of 64', () => {
    for (let index = 1; index <= 70; index += 1) {
      card(`restart-only-${index}`, index, 9)
    }
    card('closed', 71, 5)
    reopen('close', 8)
    reopen('restart')
    expect(release()).toEqual({ released: false, refusal: 'held' })
  })

  it('refuses while any card has a live edit lease, even one taken after the launch read', () => {
    card('a', 1, 5)
    reopen('restart')
    expect(readJournalDomainRestartReleaseCandidates(db, NOW)).toEqual([target.sessionId])
    lease('a')
    expect(release({ automatic: true })).toEqual({ released: false, refusal: 'editing' })
  })

  it('refuses a person’s card behind a returned one', () => {
    card('returned', 1, 5, { state: 'returned' })
    card('a', 2, 5)
    reopen('restart')
    expect(release()).toEqual({ released: false, refusal: 'order' })
  })

  it('refuses while a Stop holds the queue', () => {
    card('a', 1, 5)
    reopen('restart')
    run({ kind: 'stop', fence: 1, event: { reason: 'user-stop', turnId: 'turn-1' } })
    expect(release()).toEqual({ released: false, refusal: 'paused' })
  })

  it('releases only other agents’ mail when asked to', () => {
    card('mail', 1, 5, { from: MAIL })
    reopen('restart')
    expect(release({ onlyUnattended: true })).toEqual({ released: true })
    card('a', 2, 5)
    reopen('restart')
    expect(release({ onlyUnattended: true })).toEqual({ released: false, refusal: 'personal' })
  })

  it('counts other agents’ mail a person edited as the person’s', () => {
    // An edit drops the sender and keeps the unattended flag.
    card('edited-mail', 1, 5, { unattended: true })
    reopen('restart')
    expect(release({ onlyUnattended: true })).toEqual({ released: false, refusal: 'personal' })
  })
})

describe('a clear of the context', () => {
  function clear(sequence: number, messageIds: string[]) {
    runJournalTransaction(db, () =>
      writeJournalDomainQueueClear(db, target, sequence, { operationId: 'clear-1', messageIds })
    )
    advance(sequence)
  }

  function advance(sequence: number) {
    db.prepare(`UPDATE journal_chat_state SET last_sequence=? WHERE session_id=?`).run(
      sequence,
      target.sessionId
    )
  }

  it('that held nothing does not keep a restart’s hold', () => {
    clear(11, [])
    attempt('after-clear', 12, 'person', 12)
    advance(12)
    card('a', 1, 13)
    advance(13)
    reopen('restart')

    expect(release({ automatic: true })).toEqual({ released: true })
    expect(restarted()).toBe(false)
  })

  it('that still holds a card keeps the restart’s hold too', () => {
    card('cleared', 1, 5)
    clear(11, ['cleared'])
    card('a', 2, 12)
    advance(12)
    reopen('restart')

    expect(release({ automatic: true })).toEqual({ released: false, refusal: 'paused' })
  })
})

describe('the loop bound', () => {
  it('refuses an automatic release after a person’s send since the last one never got through', () => {
    card('a', 1, 5)
    reopen('restart')
    expect(release({ automatic: true })).toEqual({ released: true })
    const released = head().released
    attempt('sent', released + 1, 'person')
    card('b', 2, 5)
    reopen('restart')
    // Another agent's turn between launches does not count as the person's.
    attempt('mail-turn', released + 3, 'mail', released + 4)

    expect(release({ automatic: true })).toEqual({ released: false, refusal: 'loop' })
    expect(release()).toEqual({ released: true })
  })

  it('counts mail a person edited that was sent and never accepted', () => {
    card('a', 1, 5)
    reopen('restart')
    expect(release({ automatic: true })).toEqual({ released: true })
    // Edited mail is admitted as not the person's; its lost sender and the editor's stamp show it.
    attempt('edited-mail', head().released + 1, 'edited')
    card('b', 2, 5)
    reopen('restart')

    expect(release({ automatic: true })).toEqual({ released: false, refusal: 'loop' })
  })

  it('does not count another agent’s turn that was accepted', () => {
    card('a', 1, 5)
    reopen('restart')
    expect(release({ automatic: true })).toEqual({ released: true })
    const released = head().released
    attempt('mail-turn', released + 1, 'mail', released + 2)
    card('b', 2, 5)
    reopen('restart')

    expect(release({ automatic: true })).toEqual({ released: true })
  })

  it('releases a worker chat again after mail or a continuation sent since was not accepted', () => {
    card('a', 1, 5)
    reopen('restart')
    expect(release({ automatic: true })).toEqual({ released: true })
    const released = head().released
    attempt('mail', released + 1, 'mail', 'rejected')
    attempt('continue', released + 2, 'host')
    card('b', 2, 5)
    reopen('restart')

    expect(release({ automatic: true })).toEqual({ released: true })
  })

  it('counts a refused send of the person’s, and none is reset by mail that was accepted', () => {
    card('a', 1, 5)
    reopen('restart')
    expect(release({ automatic: true })).toEqual({ released: true })
    const released = head().released
    attempt('sent', released + 1, 'person', 'rejected')
    attempt('mail-turn', released + 2, 'mail', released + 3)
    card('b', 2, 5)
    reopen('restart')

    expect(release({ automatic: true })).toEqual({ released: false, refusal: 'loop' })
  })

  it('is reset by edited mail that was accepted since the release', () => {
    card('a', 1, 5)
    reopen('restart')
    expect(release({ automatic: true })).toEqual({ released: true })
    const released = head().released
    attempt('edited-mail', released + 1, 'edited', released + 2)
    attempt('sent', released + 3, 'person')
    card('b', 2, 5)
    reopen('restart')

    expect(release({ automatic: true })).toEqual({ released: true })
  })

  it('releases again when the released card was never sent', () => {
    card('a', 1, 5)
    reopen('restart')
    expect(release({ automatic: true })).toEqual({ released: true })
    reopen('restart')
    expect(release({ automatic: true })).toEqual({ released: true })
  })
})

describe('a standing restart floor', () => {
  it('is written as a mark that downgrades before the release decides', () => {
    card('steer', 1, 5, { deliveryMode: 'steer' })
    const floor = { epoch: 'e', sequence: 11 }

    expect(release({ automatic: true }, floor)).toEqual({ released: true })
    expect(head().reopened).toBe(11)
    expect(journalDomainQueueRow(db, target, 'steer')?.card.deliveryMode).toBe('queue')
  })

  it('from an older epoch writes nothing and downgrades nothing', () => {
    card('steer', 1, 5, { deliveryMode: 'steer' })
    expect(release({}, { epoch: 'older', sequence: 30 })).toEqual({ released: false })
    expect(head()).toEqual({ reopened: 0, released: 0 })
    expect(journalDomainQueueRow(db, target, 'steer')?.card.deliveryMode).toBe('steer')
  })

  it('under a close floor is not written, and the close floor refuses', () => {
    card('a', 1, 5)
    reopen('restart')
    // A close's open recovery failed after the restart mark: its floor stands above it.
    expect(release({}, { epoch: 'e', sequence: 12, held: 12 })).toEqual({
      released: false,
      refusal: 'held'
    })
    expect(head()).toEqual({ reopened: 11, released: 0 })
    expect(release({}, { epoch: 'e', sequence: 12, held: 12 })).toEqual({
      released: false,
      refusal: 'held'
    })
  })

  it('with nothing a restart held releases nothing', () => {
    card('a', 1, 5, { deliveryMode: 'steer' })
    expect(release({}, { epoch: 'e', sequence: 11, held: 11 })).toEqual({ released: false })
    expect(head()).toEqual({ reopened: 0, released: 0 })
    expect(journalDomainQueueRow(db, target, 'a')?.card.deliveryMode).toBe('steer')
  })
})

describe('the launch candidates', () => {
  it('are chats with a person’s waiting card that the writer’s guard would release', () => {
    card('a', 1, 5)
    for (const [sessionId, extra] of [
      ['mail-only', { from: MAIL }],
      // Mail a person edited keeps no sender: it is the person's now.
      ['edited-mail', { unattended: true }],
      ['marked', { holdReason: 'edit' }],
      ['closed', {}]
    ] as const) {
      addChat(sessionId)
      card(`${sessionId}-card`, 1, 5, extra, { sessionId, epoch: 'e' })
    }
    db.prepare(`UPDATE journal_chat_state SET queue_reopened_sequence=8, queue_held_sequence=8
      WHERE session_id='closed'`).run()

    expect(readJournalDomainRestartReleaseCandidates(db, NOW).sort()).toEqual([
      target.sessionId,
      'edited-mail'
    ])
  })

  it('and the loop bound read their indexes on real SQLite', () => {
    const plan = (sql: string, ...args: (string | number)[]) =>
      db
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all(...args)
        .map((row) => String(row.detail))
        .join('\n')
    expect(plan(JOURNAL_RESTART_RELEASE_CANDIDATES_SQL)).toContain('journal_queue_order')
    expect(plan(JOURNAL_RESTART_RELEASE_LOOP_SQL, 'chat-1', 'e', 1)).toContain(
      'journal_submission_submitted'
    )
  })
})
