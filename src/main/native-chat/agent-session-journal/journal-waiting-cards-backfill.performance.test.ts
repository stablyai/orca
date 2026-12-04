// Perf contract guarding PR #53787: journal_waiting_cards O(1) held/failed-pause skips, bounded prefix backfill, and linear O(N) fallback.
import { expect, it, vi } from 'vitest'
import Database from '../../sqlite/sync-database'
import { migrateJournalDomainSchema } from './database/journal-domain-migrations'
import { JOURNAL_DOMAIN_SCHEMA_001 } from './database/journal-domain-schema-001'
import {
  backfillJournalWaitingCards,
  journalWaitingCardsReady
} from './database/journal-waiting-cards-index'
import { nextJournalDomainQueueCard } from './journal-domain-submission-consume'
import { readJournalSqlInput } from './journal-sql-input-reads'
import {
  createJournalBackfillRunner,
  JournalWaitingBackfillPass,
  requestJournalSqlPoint
} from './journal-sql-point-request'
import { JournalSqlScope } from './journal-sql-scope'

const SESSION = 'perf-waiting-backfill-session'
const EPOCH = 'epoch-1'
const NOW = 1_700_000_000_000

const MAIL_PAYLOAD = JSON.stringify({
  messageId: 'head-mail',
  body: {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'mail' }],
    from: {
      kind: 'agent',
      senders: [],
      orchestration: { message: 'mail-notice', mailbox: 'm', dispatchId: null, messages: [] }
    }
  },
  queuedAt: { epoch: EPOCH, sequence: 1 },
  deliveryMode: 'queue',
  holdReason: null
})

const HELD_PAYLOAD = JSON.stringify({
  messageId: 'held',
  body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'h'.repeat(32_768) }] },
  queuedAt: { epoch: EPOCH, sequence: 1 },
  deliveryMode: 'queue',
  holdReason: 'user'
})

const PAUSED_PERSON_PAYLOAD = JSON.stringify({
  messageId: 'paused',
  body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'p'.repeat(32_768) }] },
  queuedAt: { epoch: EPOCH, sequence: 1 },
  deliveryMode: 'queue',
  holdReason: null
})

function openPreV2QueueDb(seed: (insert: Database.Statement) => void): Database.Database {
  const db = new Database(':memory:')
  db.exec(
    `${JOURNAL_DOMAIN_SCHEMA_001};
     PRAGMA user_version = 2;
     INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence)
       VALUES('${SESSION}','ws-1','${EPOCH}',10);
     INSERT INTO journal_items(
       session_id,epoch,item_id,ordinal,revision,sequence,sequence_index,owner_fence,
       hidden,root,kind,turn_marker,turn_id,turn_item_id,queue_failed_at,payload_json
     ) VALUES(
       '${SESSION}','${EPOCH}','turn-failed',0,1,1,0,1,0,1,'turn',1,'turn-failed','turn-failed',1,
       '{"itemId":"turn-failed","kind":"turn","revision":1,"sequence":1,"sequenceIndex":0,"body":{"kind":"turn","turnId":"turn-failed","state":"completed","outcome":"failure","startedAt":1,"completedAt":2}}'
     );`
  )
  const insert = db.prepare(
    `INSERT INTO journal_queue_cards(session_id,epoch,message_id,revision,state,position,payload_json)
     VALUES(?,?,?,1,?,?,?)`
  )
  db.exec('BEGIN')
  seed(insert)
  db.exec('COMMIT')
  migrateJournalDomainSchema(db)
  return db
}

function instrumentWaitingCardVisits(db: Database.Database): {
  visits: () => number
  reset: () => void
} {
  let visits = 0
  const wrapped = new WeakSet<Database.Statement>()
  const realPrepare = db.prepare.bind(db)
  vi.spyOn(db, 'prepare').mockImplementation((sql: string) => {
    const stmt = realPrepare(sql)
    if (!sql.includes('FROM journal_waiting_cards AS w') || wrapped.has(stmt)) {
      return stmt
    }
    wrapped.add(stmt)
    const realAll = stmt.all.bind(stmt)
    vi.spyOn(stmt, 'all').mockImplementation((...args: Parameters<typeof realAll>) => {
      const rows = realAll(...args)
      visits += rows.length
      return rows
    })
    return stmt
  })
  return {
    visits: () => visits,
    reset: () => {
      visits = 0
    }
  }
}

it('keeps deciding head cards at 1 foreground page and visits 0 rows on 1,000 and 10,000 held or failed-paused 32 KiB cards', async () => {
  for (const size of [1_000, 10_000]) {
    for (const mode of ['head-mail', 'all-held', 'failed-paused-person'] as const) {
      const db = openPreV2QueueDb((insert) => {
        if (mode === 'all-held') {
          for (let i = 1; i <= size; i++) {
            insert.run(SESSION, EPOCH, `held-${i}`, 'waiting', i, HELD_PAYLOAD)
          }
        } else if (mode === 'failed-paused-person') {
          for (let i = 1; i <= size; i++) {
            insert.run(SESSION, EPOCH, `paused-${i}`, 'waiting', i, PAUSED_PERSON_PAYLOAD)
          }
        } else {
          insert.run(SESSION, EPOCH, 'head-mail', 'waiting', 1, MAIL_PAYLOAD)
          for (let i = 1; i <= size; i++) {
            insert.run(SESSION, EPOCH, `trail-ret-${i}`, 'returned', i + 1, 'NOT_VALID_JSON')
          }
        }
      })
      try {
        expect(journalWaitingCardsReady(db, SESSION, EPOCH)).toBe(false)
        const tracker = instrumentWaitingCardVisits(db)
        const kinds: string[] = []
        const scheduled: string[] = []
        let readerCalls = 0
        const runner = createJournalBackfillRunner(
          () => ({
            maintain: async (op) => {
              kinds.push(op.kind)
              return backfillJournalWaitingCards(
                db,
                op.kind === 'waiting-cards-page' ? op.sessionId : ''
              )
            }
          }),
          new AbortController().signal,
          (sessionId) => scheduled.push(sessionId)
        )
        const readPoint = (operation: Parameters<typeof readJournalSqlInput>[1]) =>
          requestJournalSqlPoint(
            async (current) => {
              readerCalls += 1
              return {
                type: 'point',
                id: 1,
                result: {
                  kind: 'input-read',
                  result: readJournalSqlInput(
                    new JournalSqlScope(db, SESSION, EPOCH),
                    current?.operation.kind === 'input-read'
                      ? current.operation.operation
                      : operation
                  )
                }
              }
            },
            { sessionId: SESSION, operation: { kind: 'input-read', operation } },
            undefined,
            undefined,
            runner
          )

        // Vetoed cold batch reads waitingCardsReady=false without running any backfill or card visits.
        expect(
          await readPoint({
            kind: 'batch',
            reads: [
              { kind: 'failed-turn-live', turnItemId: 'turn-failed' },
              { kind: 'has-pending-submission' }
            ]
          })
        ).toMatchObject({
          result: { results: [{ answer: true, waitingCardsReady: false }, { answer: false }] }
        })
        expect(kinds).toEqual([])
        expect(tracker.visits()).toBe(0)

        // Partially covered queue with pending-submission veto still visits 0 cards across repeated batches.
        if (mode === 'all-held') {
          backfillJournalWaitingCards(db, SESSION)
          expect(journalWaitingCardsReady(db, SESSION, EPOCH)).toBe(false)
          db.prepare(
            `INSERT INTO journal_submission_attempts(session_id,epoch,message_id,attempt_sequence,attempt_index,current,item_id,ordinal,submitted_at,fingerprint,dispatch_state,admitted_personal,payload_json)
             VALUES(?,?, 'pend-veto', 1, 0, 1, 'orca:pend-veto', 0, 1, 'fp', 'pending', 0, '{"origin":"host"}')`
          ).run(SESSION, EPOCH)
          for (let attempt = 0; attempt < 2; attempt++) {
            expect(
              await readPoint({
                kind: 'batch',
                reads: [
                  { kind: 'failed-turn-live', turnItemId: 'turn-failed' },
                  { kind: 'has-pending-submission' }
                ]
              })
            ).toMatchObject({
              result: { results: [{ answer: true, waitingCardsReady: false }, { answer: true }] }
            })
          }
          expect(tracker.visits()).toBe(0)
          expect(kinds).toEqual([])
          db.prepare("DELETE FROM journal_submission_attempts WHERE message_id='pend-veto'").run()
        }

        readerCalls = 0
        const ensureResult = await readPoint({
          kind: 'failed-turn-live',
          turnItemId: 'turn-failed',
          ensureWaitingCards: true,
          now: NOW
        })

        // Foreground backfill is strictly capped at 1 writer page and 2 reader calls at both 1,000 and 10,000 cards.
        expect(kinds).toEqual(['waiting-cards-page'])
        expect(readerCalls).toBe(2)
        expect(scheduled).toEqual([SESSION])

        if (mode === 'head-mail') {
          expect(ensureResult).toMatchObject({ result: { answer: true, waitingCardsReady: true } })
          expect(tracker.visits()).toBe(1)
          if (size === 1_000) {
            db.prepare('DELETE FROM journal_chat_state WHERE session_id=?').run(SESSION)
            expect(backfillJournalWaitingCards(db, SESSION).more).toBe(false)
            expect(
              db
                .prepare('SELECT 1 FROM journal_waiting_cards_backfill WHERE session_id=?')
                .get(SESSION)
            ).toBeUndefined()
          }
        } else {
          // Incomplete prefix returns waitingCardsReady=false immediately (0 card visits) and hands remainder to background maintenance.
          expect(ensureResult).toMatchObject({ result: { answer: true, waitingCardsReady: false } })
          expect(tracker.visits()).toBe(0)
          expect(journalWaitingCardsReady(db, SESSION, EPOCH)).toBe(false)
          while (backfillJournalWaitingCards(db, SESSION).more) {
            // Drain background maintenance off the foreground lane.
          }
          expect(journalWaitingCardsReady(db, SESSION, EPOCH)).toBe(true)
          tracker.reset()
          expect(
            nextJournalDomainQueueCard(
              db,
              { sessionId: SESSION, epoch: EPOCH },
              {
                reopenFloor: null,
                now: NOW,
                automatic: false,
                steer: false,
                waitingOnly: true,
                knownNonUsageLimitTurnItemId: 'turn-failed'
              }
            )
          ).toEqual({ kind: 'selected', card: null })
          expect(tracker.visits()).toBe(0)
        }
      } finally {
        db.close()
      }
    }
  }
})

it('rejects immediately if stopped aborts during the final waiting-cards backfill page', async () => {
  const abortCtl = new AbortController()
  let reads = 0
  await expect(
    requestJournalSqlPoint(
      async () => {
        reads += 1
        return {
          type: 'point',
          id: 1,
          result: {
            kind: 'input-read',
            result: {
              kind: 'failed-turn-live',
              answer: true,
              waitingCardsReady: false,
              waitingCardsPending: true
            }
          }
        }
      },
      {
        sessionId: SESSION,
        operation: {
          kind: 'input-read',
          operation: {
            kind: 'failed-turn-live',
            turnItemId: 'turn-failed',
            ensureWaitingCards: true
          }
        }
      },
      undefined,
      undefined,
      createJournalBackfillRunner(
        () => ({
          maintain: async () => {
            abortCtl.abort()
            return { kind: 'waiting-cards-page', more: false }
          }
        }),
        abortCtl.signal
      )
    )
  ).rejects.toMatchObject({ name: 'AbortError' })
  expect(reads).toBe(1)
})

it('deduplicates background waiting-card backfill while a session is already draining', async () => {
  const stopped = new AbortController()
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let sweeps = 0
  let drains = 0
  const pass = new JournalWaitingBackfillPass({
    writer: { maintain: async () => ({ kind: 'waiting-cards-page', more: true }) },
    stopped,
    requestSweep: async () => {
      sweeps += 1
    },
    pages: async () => {
      drains += 1
      entered.resolve()
      await release.promise
      return false
    },
    report: () => {}
  })
  const run = pass.runner()
  await run(SESSION, undefined, 'waiting-cards-page')
  const draining = pass.drain()
  await entered.promise
  await run(SESSION, undefined, 'waiting-cards-page')
  release.resolve()
  await draining
  expect(sweeps).toBe(1)
  expect(drains).toBe(1)
})
