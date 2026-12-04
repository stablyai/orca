// Perf contract guarding PR #53787: journal_submission_tags PRIMARY KEY lookup and bounded continuation admission.
import { afterEach, expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import { createAgentSessionRecordTablesSql } from './database/journal-database-schema'
import { migrateJournalDomainSchema } from './database/journal-domain-migrations'
import { JOURNAL_DOMAIN_SCHEMA_001 } from './database/journal-domain-schema-001'
import { agentSessionRecordFixture } from '../testing/agent-session-record-test-fixture'
import { deleteJournalDomainChatRowsPage } from './journal-domain-import-discard'
import { journalDomainInputEligibility } from './journal-domain-input-eligibility'
import { pruneJournalDomainRetiredPage } from './journal-domain-maintenance'
import { invalidateJournalDomainQueue } from './journal-domain-queue-revision'
import { readJournalDomainUserStopInForce } from './journal-domain-queue-reads'
import { nextJournalDomainQueueCard } from './journal-domain-submission-consume'
import { readJournalSqlInput } from './journal-sql-input-reads'
import { applyJournalSqlSendAdmission } from './journal-sql-send-admission'
import { JournalSqlScope } from './journal-sql-scope'

const SESSION = 'perf-tag-session'
const EPOCH = 'epoch-1'
const FINGERPRINT = 'fp-continue-body'

let db: Database.Database | undefined

afterEach(() => {
  db?.close()
  db = undefined
})

function tagCount(
  database: Database.Database,
  where = '',
  ...params: (string | number | null)[]
): number {
  return Number(
    database.prepare(`SELECT count(*) AS n FROM journal_submission_tags ${where}`).get(...params)
      ?.n ?? -1
  )
}

function lookupTag(database: Database.Database, tag: string) {
  const scope = new JournalSqlScope(database, SESSION, EPOCH)
  return {
    scope,
    result: readJournalSqlInput(scope, {
      kind: 'submission-with-tag',
      fingerprint: FINGERPRINT,
      tag
    })
  }
}

function seedSameFingerprintSubmissions(
  database: Database.Database,
  count: number,
  offset = 0,
  options?: { tagRows?: boolean }
): void {
  database.exec('BEGIN')
  try {
    const insert = database.prepare(
      `INSERT INTO journal_submission_attempts(
        session_id, epoch, message_id, attempt_sequence, attempt_index, current, item_id,
        ordinal, submitted_at, fingerprint, dispatch_state, admitted_personal, payload_json
      ) VALUES (?, ?, ?, ?, 0, 1, ?, ?, ?, ?, 'accepted', 0, '{"origin":"host"}')`
    )
    const insertTag = options?.tagRows
      ? database.prepare(
          `INSERT OR IGNORE INTO journal_submission_tags(session_id, epoch, fingerprint, tag, message_id)
           VALUES (?, ?, ?, ?, ?)`
        )
      : null
    for (let i = 0; i < count; i++) {
      const seq = offset + i
      const tag = seq.toString(16).padStart(16, '0')
      const ts = 1_700_000_000_000 + seq
      const messageId = `${ts.toString()}-${tag}${'a'.repeat(16)}`
      insert.run(SESSION, EPOCH, messageId, seq + 1, `orca:${messageId}`, seq, ts, FINGERPRINT)
      insertTag?.run(SESSION, EPOCH, FINGERPRINT, tag, messageId)
    }
    database.exec('COMMIT')
  } catch (error) {
    database.exec('ROLLBACK')
    throw error
  }
}

it('uses journal_submission_tags PRIMARY KEY and keeps submission-with-tag O(log K) across 10x same-fingerprint history', () => {
  for (const count of [100, 1_000]) {
    db?.close()
    const database = new Database(':memory:')
    db = database
    migrateJournalDomainSchema(database)
    seedSameFingerprintSubmissions(database, count, 0, { tagRows: true })

    const capturedSql: string[] = []
    const realPrepare = database.prepare.bind(database)
    database.prepare = (...args) => {
      capturedSql.push(args[0])
      return realPrepare(...args)
    }
    const missScope = new JournalSqlScope(database, SESSION, EPOCH)
    const miss = readJournalSqlInput(missScope, {
      kind: 'submission-with-tag',
      fingerprint: FINGERPRINT,
      tag: 'ffffffffffffffff'
    })
    database.prepare = realPrepare
    expect(miss).toEqual({ kind: 'submission-with-tag', messageId: null })
    expect(missScope.work.rows).toBe(0)
    expect(capturedSql).toHaveLength(1)
    const plan = database
      .prepare(`EXPLAIN QUERY PLAN ${capturedSql[0]!}`)
      .all(SESSION, EPOCH, FINGERPRINT, 'ffffffffffffffff')
      .map((row) => String(row.detail ?? ''))
      .join('\n')
    expect(plan).toContain('USING PRIMARY KEY')
    expect(plan).toContain('USING INDEX journal_submission_head')

    const targetTag = (count - 1).toString(16).padStart(16, '0')
    const hitLookup = lookupTag(database, targetTag)
    expect(hitLookup.result).toEqual({
      kind: 'submission-with-tag',
      messageId: expect.stringMatching(new RegExp(`^\\d{13}-${targetTag}[0-9a-f]{16}$`))
    })
    expect(hitLookup.scope.work.rows).toBe(1)

    // Rejecting or retiring the submission excludes it via the journal_submission_head join with zero triggers.
    const hitMessageId =
      hitLookup.result.kind === 'submission-with-tag' ? hitLookup.result.messageId : null
    expect(hitMessageId).toEqual(expect.any(String))
    database
      .prepare(
        "UPDATE journal_submission_attempts SET dispatch_state='rejected' WHERE session_id=? AND epoch=? AND message_id=?"
      )
      .run(SESSION, EPOCH, hitMessageId)
    expect(lookupTag(database, targetTag).result).toEqual({
      kind: 'submission-with-tag',
      messageId: null
    })
    // Replacing the rejected tag keeps at most 1 row per (session_id, epoch, fingerprint, tag).
    database
      .prepare(
        'INSERT OR REPLACE INTO journal_submission_tags(session_id, epoch, fingerprint, tag, message_id) VALUES (?, ?, ?, ?, ?)'
      )
      .run(SESSION, EPOCH, FINGERPRINT, targetTag, '1700000099999-replacement000000000000000000000')
    expect(
      tagCount(
        database,
        'WHERE session_id=? AND epoch=? AND fingerprint=? AND tag=?',
        SESSION,
        EPOCH,
        FINGERPRINT,
        targetTag
      )
    ).toBe(1)
  }
})

it('does not scan pre-upgrade history on startup and keeps post-upgrade submission-with-tag O(log K)', () => {
  for (const postUpgradeCount of [100, 1_000]) {
    db?.close()
    const database = new Database(':memory:')
    db = database
    database.exec(JOURNAL_DOMAIN_SCHEMA_001)
    database.pragma('user_version = 2')
    // Pre-upgrade history predates this feature and must not be scanned on open.
    seedSameFingerprintSubmissions(database, 500, 0)
    migrateJournalDomainSchema(database)
    expect(tagCount(database)).toBe(0)

    // Post-upgrade tagged continuations stay O(log K) via PRIMARY KEY.
    seedSameFingerprintSubmissions(database, postUpgradeCount, 1_000, { tagRows: true })
    const missLookup = lookupTag(database, 'ffffffffffffffff')
    expect(missLookup.result).toEqual({ kind: 'submission-with-tag', messageId: null })
    expect(missLookup.scope.work.rows).toBe(0)

    const targetTag = (1_000 + postUpgradeCount - 1).toString(16).padStart(16, '0')
    const hitLookup = lookupTag(database, targetTag)
    expect(hitLookup.result).toEqual({
      kind: 'submission-with-tag',
      messageId: expect.stringMatching(new RegExp(`^\\d{13}-${targetTag}[0-9a-f]{16}$`))
    })
    expect(hitLookup.scope.work.rows).toBe(1)
  }
})

it('installs zero triggers on journal_submission_attempts, avoids probes on untagged retirement/delete, and prunes tags by epoch/chat', () => {
  const database = new Database(':memory:')
  db = database
  migrateJournalDomainSchema(database)

  // No triggers on journal_submission_attempts: ordinary sends, mail, retirements, and deletes never probe journal_submission_tags.
  const triggerSqls = database
    .prepare(
      "SELECT name FROM sqlite_schema WHERE type='trigger' AND name LIKE 'journal_submission_tags_%'"
    )
    .all()
  expect(triggerSqls).toEqual([])
  for (const stmt of [
    "EXPLAIN UPDATE journal_submission_attempts SET current=0, dispatch_state='rejected' WHERE session_id=? AND epoch=? AND message_id=?",
    'EXPLAIN DELETE FROM journal_submission_attempts WHERE session_id=? AND epoch=? AND message_id=?'
  ]) {
    const ops = database
      .prepare(stmt)
      .all(SESSION, EPOCH, 'any')
      .map(
        (row) => `${String(row.opcode ?? '')}:${String(row.p4 ?? '')}:${String(row.comment ?? '')}`
      )
      .join('\n')
    expect(ops).not.toContain('journal_submission_tags')
  }

  // Ordinary client sends (admitted_personal=1) and untagged host coordinator mail (admitted_personal=0) insert 0 tag rows.
  const insertAttempt = database.prepare(
    `INSERT INTO journal_submission_attempts(session_id, epoch, message_id, attempt_sequence, attempt_index, current, item_id, ordinal, submitted_at, fingerprint, dispatch_state, admitted_personal, payload_json) VALUES (?, ?, ?, ?, 0, 1, ?, ?, ?, ?, 'pending', ?, ?)`
  )
  const addAttempt = (id: string, seq: number, ts: number, personal: number, origin: string) =>
    insertAttempt.run(
      SESSION,
      EPOCH,
      id,
      seq,
      `orca:${id}`,
      seq - 1,
      ts,
      FINGERPRINT,
      personal,
      origin
    )
  for (let i = 0; i < 50; i++) {
    const clientId = `${(1_700_000_000_000 + i).toString()}-${i.toString(16).padStart(32, '0')}`
    addAttempt(clientId, i + 1, 1_700_000_000_000 + i, 1, '{"origin":"client"}')
    const mailId = `${(1_700_000_001_000 + i).toString()}-${(i + 1000).toString(16).padStart(32, '0')}`
    addAttempt(mailId, i + 51, 1_700_000_001_000 + i, 0, '{"origin":"host"}')
  }
  const beforeSettle = Number(database.prepare('SELECT total_changes() AS n').get()?.n ?? 0)
  database
    .prepare(
      "UPDATE journal_submission_attempts SET dispatch_state='accepted' WHERE session_id=? AND epoch=?"
    )
    .run(SESSION, EPOCH)
  expect(Number(database.prepare('SELECT total_changes() AS n').get()?.n ?? 0) - beforeSettle).toBe(
    100
  )
  expect(tagCount(database)).toBe(0)

  // Explicitly tagged continuation: accepted hits, retired/rejected misses, and epoch prune + chat delete clean the tag table directly.
  const contId = '1700000002000-abcdef0123456789fedcba9876543210'
  addAttempt(contId, 200, 1_700_000_002_000, 0, '{"origin":"host"}')
  const insertTag = database.prepare(
    'INSERT INTO journal_submission_tags(session_id, epoch, fingerprint, tag, message_id) VALUES (?, ?, ?, ?, ?)'
  )
  insertTag.run(SESSION, EPOCH, FINGERPRINT, 'abcdef0123456789', contId)
  database
    .prepare(
      "UPDATE journal_submission_attempts SET dispatch_state='accepted' WHERE session_id=? AND epoch=? AND message_id=?"
    )
    .run(SESSION, EPOCH, contId)
  expect(lookupTag(database, 'abcdef0123456789').result).toEqual({
    kind: 'submission-with-tag',
    messageId: contId
  })

  // Epoch pruning deletes retired-epoch rows from journal_submission_tags directly.
  database
    .prepare(
      "INSERT INTO journal_chat_state(session_id, workspace_id, epoch, last_sequence) VALUES (?, 'ws-1', 'epoch-2', 1)"
    )
    .run(SESSION)
  for (let pass = 0; pass < 10; pass++) {
    const res = pruneJournalDomainRetiredPage(database, {
      sessionId: SESSION,
      epoch: 'epoch-2',
      generation: 1
    })
    if (res.kind !== 'domain-retired' || !res.more) {
      break
    }
  }
  expect(tagCount(database, 'WHERE session_id=? AND epoch=?', SESSION, EPOCH)).toBe(0)

  // Chat deletion removes remaining tag rows across all epochs directly.
  insertTag.run(SESSION, 'epoch-2', FINGERPRINT, 'abcdef0123456789', contId)
  deleteJournalDomainChatRowsPage(database, SESSION)
  expect(tagCount(database)).toBe(0)
})

it('reads userStopInForce without scanning failed-turn journal_items on fresh and upgraded v2 schemas', async () => {
  for (const upgradedV2 of [false, true]) {
    db?.close()
    const database = new Database(':memory:')
    db = database
    if (upgradedV2) {
      database.exec(JOURNAL_DOMAIN_SCHEMA_001)
      database.pragma('user_version = 2')
    }
    migrateJournalDomainSchema(database)
    database.exec(createAgentSessionRecordTablesSql())
    const sessionRecord = agentSessionRecordFixture({ sessionId: SESSION })
    database
      .prepare('INSERT INTO agent_session_records(session_id, record_json) VALUES (?, ?)')
      .run(SESSION, JSON.stringify(sessionRecord))
    database
      .prepare(
        `INSERT INTO journal_chat_state(session_id, workspace_id, epoch, last_sequence)
         VALUES (?, 'ws-1', ?, 1100)`
      )
      .run(SESSION, EPOCH)
    // Seed an unresolved failed turn with 1,000 linked rows.
    database.exec('BEGIN')
    try {
      database
        .prepare(
          `INSERT INTO journal_items(session_id, epoch, item_id, ordinal, revision, sequence, sequence_index, owner_fence, hidden, root, kind, turn_marker, turn_id, turn_item_id, queue_failed_outcome, queue_failed_at, payload_json) VALUES (?, ?, 'turn-failed', 0, 1, 1, 0, 1, 0, 1, 'turn', 1, 'turn-failed', 'turn-failed', 1, 1, ?)`
        )
        .run(
          SESSION,
          EPOCH,
          '{"itemId":"turn-failed","kind":"turn","revision":1,"sequence":1,"sequenceIndex":0,"body":{"kind":"turn","turnId":"turn-failed","state":"completed","outcome":"failure","startedAt":1,"completedAt":2}}'
        )
      const insertRow = database.prepare(
        `INSERT INTO journal_items(session_id, epoch, item_id, ordinal, revision, sequence, sequence_index, owner_fence, hidden, root, kind, turn_item_id, payload_json) VALUES (?, ?, ?, ?, 1, ?, 0, 1, 0, 1, 'status', 'turn-failed', '{"body":{"tone":"info"}}')`
      )
      for (let i = 1; i <= 1_000; i++) {
        insertRow.run(SESSION, EPOCH, `row-${i}`, i, i + 1)
      }
      database.exec('COMMIT')
    } catch (error) {
      database.exec('ROLLBACK')
      throw error
    }

    const preparedSql: string[] = []
    const realPrepare: typeof database.prepare = database.prepare.bind(database)
    database.prepare = (...args) => {
      preparedSql.push(args[0])
      return realPrepare(...args)
    }

    const target = { sessionId: SESSION, epoch: EPOCH }
    expect(readJournalDomainUserStopInForce(database, target)).toBeNull()

    // Manual stop holds until a coordinator resume or later personal accepted turn lifts it.
    const manualStop = { sequence: 1050, event: { reason: 'user-stop', at: 1_700_000_000_000 } }
    realPrepare(
      `UPDATE journal_chat_state SET queue_latest_stop_json=?, queue_manual_stop_json=? WHERE session_id=? AND epoch=?`
    ).run(JSON.stringify(manualStop), JSON.stringify(manualStop), SESSION, EPOCH)
    expect(readJournalDomainUserStopInForce(database, target)).toEqual(manualStop)

    // Coordinator resume lifts the manual stop.
    realPrepare(
      `UPDATE journal_chat_state SET queue_resumed_sequence=1060 WHERE session_id=? AND epoch=?`
    ).run(SESSION, EPOCH)
    expect(readJournalDomainUserStopInForce(database, target)).toBeNull()

    expect(preparedSql.some((sql) => sql.includes('journal_items'))).toBe(false)
    expect(preparedSql.some((sql) => sql.includes('usage_limit'))).toBe(false)

    // Queue card selection skips returned card bodies (invalid JSON never decoded) and stops on page 1 at an edit hold.
    const insertCard = realPrepare(
      `INSERT INTO journal_queue_cards(
        session_id, epoch, message_id, revision, state, position, payload_json, item_owner_json
      ) VALUES (?, ?, ?, 1, 'returned', ?, ?, '{"fence":1}')`
    )
    const cardPayload = JSON.stringify({
      messageId: 'c',
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'hi' }] },
      queuedAt: { epoch: EPOCH, sequence: 1 },
      deliveryMode: 'queue',
      holdReason: null
    })
    for (let i = 1; i <= 130; i++) {
      insertCard.run(SESSION, EPOCH, `ret-${i}`, i, 'NOT_VALID_JSON')
    }
    preparedSql.length = 0
    expect(
      nextJournalDomainQueueCard(database, target, {
        reopenFloor: null,
        now: 1_700_000_000_000,
        automatic: false,
        steer: false,
        knownNonUsageLimitTurnItemId: 'turn-failed'
      })
    ).toEqual({ kind: 'selected', card: null })
    expect(preparedSql.some((sql) => sql.includes('journal_items'))).toBe(false)
    // An edit hold on returned card 1 stops automatic selection on page 1 without scanning later pages.
    realPrepare(
      `INSERT INTO journal_edit_leases(session_id, epoch, owner_id, caller_key, edit_id, message_id, card_revision, expires_at)
       VALUES (?, ?, 'owner-ret', 'caller-ret', 'edit-ret', 'ret-1', 1, ?)`
    ).run(SESSION, EPOCH, 1_800_000_000_000)
    preparedSql.length = 0
    expect(
      nextJournalDomainQueueCard(database, target, {
        reopenFloor: null,
        now: 1_700_000_000_000,
        automatic: true,
        steer: false
      })
    ).toEqual({ kind: 'selected', card: null })
    expect(preparedSql.filter((sql) => sql.includes('journal_queue_cards'))).toHaveLength(1)
    realPrepare('DELETE FROM journal_edit_leases WHERE session_id=? AND epoch=?').run(
      SESSION,
      EPOCH
    )

    const explain = (sql: string, ...params: (string | number | null)[]) =>
      realPrepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all(...params)
        .map((r) => String(r.detail ?? ''))
        .join(' | ')
    // sent-after uses covering index journal_submission_non_refused and skips rejected rows.
    expect(
      explain(
        `SELECT 1 FROM journal_submission_attempts INDEXED BY journal_submission_non_refused WHERE session_id=? AND epoch=? AND current=1 AND accepted_sequence IS NOT NULL AND dispatch_state<>'rejected' AND accepted_sequence>? LIMIT 1`,
        SESSION,
        EPOCH,
        0
      )
    ).toContain('USING INDEX journal_submission_non_refused')
    const insertRejected = realPrepare(
      `INSERT INTO journal_submission_attempts(session_id, epoch, message_id, attempt_sequence, attempt_index, current, item_id, ordinal, submitted_at, accepted_sequence, fingerprint, dispatch_state, admitted_personal, payload_json) VALUES (?, ?, ?, ?, 0, 1, ?, ?, ?, ?, ?, 'rejected', 0, '{}')`
    )
    for (let i = 1; i <= 200; i++) {
      insertRejected.run(SESSION, EPOCH, `rej-${i}`, i, `orca:rej-${i}`, i, i, i + 10, FINGERPRINT)
    }
    const sentAfterScope = new JournalSqlScope(database, SESSION, EPOCH)
    expect(readJournalSqlInput(sentAfterScope, { kind: 'sent-after', sequence: 0 })).toEqual({
      kind: 'sent-after',
      answer: false
    })
    expect(sentAfterScope.work.rows).toBe(0)

    // Send-admission eligibility skips recovered unknown sends when handover is unread.
    const insertRecoveredUnknown = realPrepare(
      `INSERT INTO journal_submission_attempts(session_id, epoch, message_id, attempt_sequence, attempt_index, current, item_id, ordinal, submitted_at, fingerprint, dispatch_state, recovered, admitted_personal, payload_json) VALUES (?, ?, ?, ?, 0, 1, ?, ?, ?, ?, 'unknown', 1, 0, 'NOT_VALID_JSON')`
    )
    for (let i = 1; i <= 200; i++) {
      insertRecoveredUnknown.run(
        SESSION,
        EPOCH,
        `unk-${i}`,
        i + 500,
        `orca:unk-${i}`,
        i + 500,
        i + 500,
        FINGERPRINT
      )
    }
    const eligScope = new JournalSqlScope(database, SESSION, EPOCH)
    const elig = journalDomainInputEligibility(eligScope, {
      handle: 'owner-1',
      record: null,
      operationalRevision: 1,
      openedThrough: { epoch: EPOCH, sequence: 0 },
      handingOver: [],
      continuingUnadmitted: [],
      finalizing: []
    })
    expect(elig.work.owesAnySend()).toBe(false)
    expect(elig.prompts).toEqual([])
    expect(elig.pending).toBeUndefined()
    expect(
      explain(
        `SELECT message_id,ordinal,payload_json FROM journal_submission_attempts INDEXED BY journal_submission_sending WHERE session_id=? AND epoch=? AND current=1 AND dispatch_state='pending' AND (ordinal,message_id)>(?,?) ORDER BY ordinal,message_id LIMIT ?`,
        SESSION,
        EPOCH,
        -1,
        '',
        128
      )
    ).toContain('USING INDEX journal_submission_sending')
    // Only the bounded turn-boundary rows are inspected; all 200 recovered unknown rows ('NOT_VALID_JSON') are skipped.
    expect(eligScope.work.rows).toBeLessThanOrEqual(3)

    const admitTagged = (clientMessageId: string, noWaitingCards = true, fence = 1) => {
      database.exec('BEGIN')
      try {
        return applyJournalSqlSendAdmission(
          database,
          '/tmp/perf-state',
          {
            target: { sessionId: SESSION, epoch: EPOCH, ownerToken: 'owner-1' },
            savedAt: 1_700_000_000_000,
            operation: {
              kind: 'send-admission',
              fromPerson: false,
              fromAgent: false,
              deliveryMode: 'steer',
              input: {
                clientMessageId,
                body: {
                  kind: 'message',
                  role: 'user',
                  blocks: [{ type: 'text', text: 'continue' }]
                },
                payloadFingerprint: FINGERPRINT,
                fence,
                handoverRecorded: true,
                origin: 'host',
                options: {},
                submissionTag: '0123456789abcdef',
                knownNonUsageLimitTurnItemId: 'turn-failed'
              }
            },
            facts: {
              identity: {
                sessionId: SESSION,
                workspaceId: 'ws-1',
                hostId: 'local',
                agent: 'antigravity',
                providerHandle: null
              },
              ...(noWaitingCards ? { noWaitingCards: true as const } : {}),
              send: {
                handle: 'owner-1',
                record: {
                  currentFence: fence,
                  ownerObservation: { claimStatus: 'live', handoffStage: null, unreconciled: false }
                },
                child: { fence },
                operationalRevision: 1,
                openedThrough: { epoch: EPOCH, sequence: 0 },
                handingOver: [],
                continuingUnadmitted: [],
                finalizing: []
              }
            }
          },
          1_700_000_000_000
        )
      } finally {
        database.exec('ROLLBACK')
      }
    }

    const refused = (reason: string) => ({ kind: 'refused', refusal: { details: { reason } } })
    const clearTable = (table: string) =>
      realPrepare(`DELETE FROM ${table} WHERE session_id=? AND epoch=?`).run(SESSION, EPOCH)
    const delItem = (id: string) =>
      realPrepare('DELETE FROM journal_items WHERE session_id=? AND epoch=? AND item_id=?').run(
        SESSION,
        EPOCH,
        id
      )
    const insertLease = realPrepare(
      `INSERT INTO journal_edit_leases(session_id, epoch, owner_id, caller_key, edit_id, message_id, card_revision, expires_at) VALUES (?, ?, 'owner-1', 'caller-1', ?, ?, 1, ?)`
    )

    // With noWaitingCards: true, send admission touches 0 journal_queue_cards range scans over 130 returned cards.
    preparedSql.length = 0
    expect(admitTagged('1700000003000-0123456789abcdef0123456789abcdef').value).toMatchObject({
      kind: 'admitted'
    })
    expect(
      preparedSql.filter(
        (sql) =>
          sql.includes('journal_queue_cards') &&
          !sql.includes('message_id=?') &&
          !sql.includes('journal_edit_leases')
      )
    ).toEqual([])
    expect(
      explain(
        `SELECT 1 FROM journal_edit_leases AS lease JOIN journal_queue_cards AS card ON card.session_id=lease.session_id AND card.epoch=lease.epoch AND card.message_id=lease.message_id AND card.revision=lease.card_revision AND card.state IN ('waiting','returned') WHERE lease.session_id=? AND lease.epoch=? AND lease.expires_at>? LIMIT 1`,
        SESSION,
        EPOCH,
        1_700_000_000_000
      )
    ).toContain('journal_edit_leases_deadline')

    // Pending prompt + 100 unrecovered unknowns supersedes without scanning journal_submission_recovery.
    realPrepare(
      `INSERT INTO journal_items(session_id, epoch, item_id, ordinal, revision, sequence, sequence_index, owner_fence, hidden, root, kind, lifecycle_state, payload_json) VALUES (?, ?, 'prompt-1', 1001, 1, 1001, 0, 1, 0, 1, 'question', 'pending', ?)`
    ).run(
      SESSION,
      EPOCH,
      '{"itemId":"prompt-1","kind":"question","revision":1,"sequence":1001,"sequenceIndex":0,"body":{"kind":"question","requestId":"prompt-1","resolution":{"state":"pending"},"questions":[]}}'
    )
    const insertUnrecovered = realPrepare(
      `INSERT INTO journal_submission_attempts(session_id, epoch, message_id, attempt_sequence, attempt_index, current, item_id, ordinal, submitted_at, fingerprint, dispatch_state, admitted_personal, recovered, payload_json) VALUES (?, ?, ?, ?, 0, 1, ?, ?, ?, 'fp', 'unknown', 0, 0, 'NOT_VALID_JSON')`
    )
    for (let i = 1; i <= 100; i++) {
      insertUnrecovered.run(
        SESSION,
        EPOCH,
        `unrec-${i}`,
        2000 + i,
        `orca:unrec-${i}`,
        2000 + i,
        1_700_000_000_000 + i
      )
    }
    preparedSql.length = 0
    expect(admitTagged('1700000003001-0123456789abcdef0123456789abcdef').value).toMatchObject(
      refused('continuationSuperseded')
    )
    expect(preparedSql.filter((sql) => sql.includes('journal_submission_recovery'))).toEqual([])
    delItem('prompt-1')

    // Newer completed turn supersedes BEFORE touching journal_submission_recovery.
    realPrepare(
      `INSERT INTO journal_items(session_id, epoch, item_id, ordinal, revision, sequence, sequence_index, owner_fence, hidden, root, kind, turn_marker, turn_id, turn_item_id, payload_json) VALUES (?, ?, 'turn-newer', 1002, 1, 1002, 0, 1, 0, 1, 'turn', 1, 'turn-newer', 'turn-newer', ?)`
    ).run(
      SESSION,
      EPOCH,
      '{"itemId":"turn-newer","kind":"turn","revision":1,"sequence":1002,"sequenceIndex":0,"body":{"kind":"turn","turnId":"turn-newer","state":"completed","outcome":"success","startedAt":10,"completedAt":11}}'
    )
    preparedSql.length = 0
    expect(admitTagged('1700000003003-0123456789abcdef0123456789abcdef').value).toMatchObject(
      refused('continuationSuperseded')
    )
    expect(preparedSql.filter((sql) => sql.includes('journal_submission_recovery'))).toEqual([])
    delItem('turn-newer')
    preparedSql.length = 0
    expect(admitTagged('1700000003005-0123456789abcdef0123456789abcdef').value).toMatchObject({
      kind: 'admitted'
    })
    const recoveryQueries = preparedSql.filter((sql) => sql.includes('journal_submission_recovery'))
    expect(recoveryQueries).toHaveLength(1)
    const recoveryPlan = explain(recoveryQueries[0]!, SESSION, EPOCH)
    expect(recoveryPlan).toContain('USING INDEX journal_submission_recovery')
    expect(recoveryPlan).not.toContain('TEMP B-TREE')

    // Out-of-order fence upgrade: earlier-ordinal live-fence pending/unknown behind higher-ordinal legacy unknown supersedes.
    const insertFenceRow = realPrepare(
      `INSERT INTO journal_submission_attempts(session_id, epoch, message_id, attempt_sequence, attempt_index, current, item_id, ordinal, submitted_at, fingerprint, dispatch_state, dispatch_fence, admitted_personal, recovered, payload_json) VALUES (?, ?, ?, ?, 0, 1, ?, ?, ?, 'fp', ?, ?, 0, 0, ?)`
    )
    for (const state of ['pending', 'unknown'] as const) {
      const id = `ho-${state}`
      const payload = JSON.stringify({
        clientMessageId: id,
        itemId: `orca:${id}`,
        payloadFingerprint: 'fp',
        fence: 2,
        origin: 'client',
        submittedAt: 1_700_000_000_001,
        dispatchState: state,
        handedOverAt: 1_700_000_000_001
      })
      insertFenceRow.run(
        SESSION,
        EPOCH,
        id,
        1,
        `orca:${id}`,
        1,
        1_700_000_000_001,
        state,
        2,
        payload
      )
      expect(
        admitTagged('1700000003006-0123456789abcdef0123456789abcdef', true, 2).value
      ).toMatchObject(refused('continuationSuperseded'))
      realPrepare('DELETE FROM journal_submission_attempts WHERE message_id=?').run(id)
    }
    realPrepare(
      "DELETE FROM journal_submission_attempts WHERE session_id=? AND epoch=? AND message_id LIKE 'unrec-%'"
    ).run(SESSION, EPOCH)

    // Live edit lease on returned card (even with noWaitingCards: true) refuses with claimConflicted.
    insertLease.run(SESSION, EPOCH, 'edit-ret', 'ret-1', 1_800_000_000_000)
    expect(admitTagged('1700000003002-0123456789abcdef0123456789abcdef').value).toMatchObject(
      refused('claimConflicted')
    )
    clearTable('journal_edit_leases')

    // 64 held waiting cards + 1 eligible card behind 2,000 returned cards jumps straight to card 65 in 1 LIMIT 1 statement (0 held rows scanned).
    for (let i = 131; i <= 2001; i++) {
      if (i !== 1001) {
        insertCard.run(SESSION, EPOCH, i === 1002 ? 'ret-after' : `ret-${i}`, i, 'NOT_VALID_JSON')
      }
    }
    const insertTailWait = realPrepare(
      `INSERT INTO journal_queue_cards(session_id, epoch, message_id, revision, state, position, payload_json, item_owner_json) VALUES (?, ?, ?, 1, 'waiting', ?, ?, '{"fence":1}')`
    )
    const heldPayload = JSON.stringify({ ...JSON.parse(cardPayload), holdReason: 'user' })
    insertTailWait.run(SESSION, EPOCH, 'wait-tail', 1001, heldPayload)
    for (let i = 2; i <= 64; i++) {
      insertTailWait.run(SESSION, EPOCH, `wait-tail-${i}`, 2000 + i, heldPayload)
    }
    insertTailWait.run(SESSION, EPOCH, 'wait-tail-65', 2065, cardPayload)
    insertLease.run(SESSION, EPOCH, 'edit-late', 'ret-after', 1_800_000_000_000)
    const baseSel = { reopenFloor: null, now: 1_700_000_000_000, steer: false }
    const pickWaiting = () =>
      nextJournalDomainQueueCard(database, target, {
        ...baseSel,
        automatic: false,
        waitingOnly: true
      })
    preparedSql.length = 0
    expect(
      admitTagged('1700000003004-0123456789abcdef0123456789abcdef', false).value
    ).toMatchObject(refused('claimConflicted'))
    expect(preparedSql.filter((sql) => sql.includes('COUNT(*)'))).toEqual([])
    const waitingQueries = preparedSql.filter((sql) => sql.includes("AND card.state='waiting'"))
    expect(waitingQueries).toHaveLength(1)
    expect(waitingQueries[0]).toContain('AS meta_json')
    expect(waitingQueries[0]).toContain('LIMIT 1')
    expect(explain(waitingQueries[0]!, 1_700_000_000_000, SESSION, EPOCH)).toContain(
      'SEARCH w USING PRIMARY KEY'
    )
    clearTable('journal_edit_leases')
    preparedSql.length = 0
    expect(
      admitTagged('1700000003007-0123456789abcdef0123456789abcdef', false).value
    ).toMatchObject(refused('continuationSuperseded'))
    expect(preparedSql.filter((sql) => sql.includes("AND card.state='waiting'"))).toHaveLength(1)

    // 1,000 all-held waiting cards with 32 KiB payloads: writer admission queries w.held=0 once and reads 0 rows (never scans held payloads).
    const bigHeldPayload = JSON.stringify({
      ...JSON.parse(cardPayload),
      holdReason: 'user',
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'h'.repeat(32_768) }] }
    })
    clearTable('journal_queue_cards')
    database.exec('BEGIN')
    for (let i = 1; i <= 1_000; i++) {
      insertTailWait.run(SESSION, EPOCH, `held-big-${i}`, i, bigHeldPayload)
    }
    database.exec('COMMIT')
    invalidateJournalDomainQueue(database, target)
    preparedSql.length = 0
    expect(
      admitTagged('1700000003008-0123456789abcdef0123456789abcdef', false).value
    ).toMatchObject({ kind: 'admitted' })
    const heldVetoQueries = preparedSql.filter((sql) => sql.includes("AND card.state='waiting'"))
    expect(heldVetoQueries).toHaveLength(1)
    expect(realPrepare(heldVetoQueries[0]!).all(1_700_000_000_000, SESSION, EPOCH)).toEqual([])
    clearTable('journal_submission_tags')
    realPrepare(
      "DELETE FROM journal_submission_attempts WHERE message_id LIKE '1700000003008-%'"
    ).run()

    // Failed-turn invalidation + first-card veto at 100 and 1,000 waiting+returned cards: 1 LIMIT 1 statement, 1 row, <4 KiB, 0 rebuild scans.
    const bigPayload = JSON.stringify({
      ...JSON.parse(cardPayload),
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'x'.repeat(65_536) }] }
    })
    for (const n of [100, 1_000]) {
      clearTable('journal_queue_cards')
      for (let i = 1; i <= n; i++) {
        insertTailWait.run(SESSION, EPOCH, `wait-big-${i}`, i, bigPayload)
        insertCard.run(SESSION, EPOCH, `ret-big-${i}`, n + i, 'NOT_VALID_JSON')
      }
      invalidateJournalDomainQueue(database, target)
      preparedSql.length = 0
      expect(
        admitTagged(
          `1700000004${String(n).padStart(3, '0')}-0123456789abcdef0123456789abcdef`,
          false
        ).value
      ).toMatchObject(refused('continuationSuperseded'))
      expect(preparedSql.filter((sql) => sql.includes('SELECT message_id, position'))).toEqual([])
      const vetoQueries = preparedSql.filter((sql) => sql.includes("AND card.state='waiting'"))
      expect(vetoQueries).toHaveLength(1)
      const vetoRows = realPrepare(vetoQueries[0]!).all(1_700_000_000_000, SESSION, EPOCH)
      expect(vetoRows).toHaveLength(1)
      expect(vetoRows[0]?.payload_json).toBeNull()
      expect(Buffer.byteLength(JSON.stringify(vetoRows), 'utf8')).toBeLessThan(4096)
    }

    // >1,000-deep JSON payload falls back cleanly without SQLite malformed-JSON error.
    let deep: unknown = null
    for (let i = 0; i < 1_005; i++) {
      deep = [deep]
    }
    const deepBody = {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'tool-call', name: 'x', input: deep }]
    }
    clearTable('journal_queue_cards')
    insertTailWait.run(
      SESSION,
      EPOCH,
      'wait-deep',
      1,
      JSON.stringify({ ...JSON.parse(cardPayload), body: deepBody })
    )
    expect(pickWaiting()).toEqual({
      kind: 'selected',
      card: { position: 1, messageId: 'wait-deep' }
    })

    // Lazy card decoding: with 64 waiting cards and an edit lease on card 1, automatic selection decodes 0 card bodies.
    clearTable('journal_queue_cards')
    for (let i = 1; i <= 64; i++) {
      insertTailWait.run(SESSION, EPOCH, `wait-${i}`, i, i === 1 ? cardPayload : 'NOT_VALID_JSON')
    }
    insertLease.run(SESSION, EPOCH, 'edit-1', 'wait-1', 1_800_000_000_000)
    expect(nextJournalDomainQueueCard(database, target, { ...baseSel, automatic: true })).toEqual({
      kind: 'selected',
      card: null
    })
    expect(
      nextJournalDomainQueueCard(database, target, { ...baseSel, automatic: false })
    ).toMatchObject({ kind: 'selected', editHeld: true })
  }
})
