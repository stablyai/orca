import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import Database from '../../sqlite/sync-database'
import { migrateJournalDomainSchema } from './journal-domain-schema'
import { hasAcceptedOrdinarySubmissionAfter } from './journal-sql-history-existence'
import { AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION } from '../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalMessageItem
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import { JournalForkStages } from './journal-fork-stages'
import { JournalSqlBatch } from './journal-sql-batch'
import { JournalSqlCommand } from './journal-sql-command'
import { hasJournalTableIndex } from './journal-sql-index-presence'
import { runJournalSqlWorkerWrites } from './journal-sql-worker-writes'
import type { JournalSqlWriteContext, JournalSqlWriteRequest } from './journal-sql-write-request'

const directories: string[] = []
afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

const target = { sessionId: 'chat', epoch: 'epoch' }

function messageBody(text: string, command?: boolean): string {
  const body: AgentJournalMessageItem = {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text }],
    ...(command ? { command: { name: 'status' } } : {})
  }
  return JSON.stringify(body)
}

function insertAcceptedSubmission(
  db: Database,
  index: number,
  options: {
    dispatchFence: number
    handoverFence: number | null
    body: string
    current?: 0 | 1
  }
): string {
  const messageId = `msg-${index}`
  const itemId = `sub:${index}`
  const current = options.current ?? 1
  db.prepare(
    `INSERT INTO journal_submission_attempts(
      session_id, epoch, message_id, attempt_sequence, attempt_index, current, item_id, ordinal,
      submitted_at, accepted_sequence, submitted_sequence, fingerprint, dispatch_state,
      dispatch_fence, handover_fence, admission_body_json, payload_json
    ) VALUES(
      'chat', 'epoch', ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, 'accepted', ?, ?, ?, '{}'
    )`
  ).run(
    messageId,
    index,
    current,
    itemId,
    index,
    1_800_000_000_000 + index,
    index,
    index,
    `fp-${index}`,
    options.dispatchFence,
    options.handoverFence,
    options.body
  )
  if (current === 0) {
    db.prepare(
      `INSERT INTO journal_items(
        session_id, epoch, item_id, ordinal, revision, sequence, sequence_index, owner_fence, payload_json
      ) VALUES('chat', 'epoch', ?, ?, 1, ?, 0, ?, ?)`
    ).run(
      itemId,
      index,
      index,
      options.dispatchFence,
      JSON.stringify({ body: JSON.parse(options.body) })
    )
  }
  return itemId
}

function insertRejectedSubmission(db: Database, index: number, dispatchFence: number): void {
  db.prepare(
    `INSERT INTO journal_submission_attempts(
      session_id, epoch, message_id, attempt_sequence, attempt_index, current, item_id, ordinal,
      submitted_at, accepted_sequence, submitted_sequence, fingerprint, dispatch_state,
      dispatch_fence, handover_fence, admission_body_json, payload_json
    ) VALUES(
      'chat', 'epoch', ?, ?, 0, 1, ?, ?, ?, NULL, NULL, ?, 'rejected', ?, NULL, ?, '{}'
    )`
  ).run(
    `rej-${index}`,
    index,
    `rej:${index}`,
    index,
    1_800_000_000_000 + index,
    `fp-rej-${index}`,
    dispatchFence,
    messageBody(`rejected-${index}`)
  )
}

// Perf contract (PR #56200): provider handoff consumption must seek the effective-fence range
// via journal_submission_accepted_fence instead of scanning pre-switch accepted sends.
it('seeks only the post-switch effective-fence range and preserves fallback equivalence', () => {
  const directory = mkdtempSync(join(tmpdir(), 'orca-handoff-consumed-perf-'))
  directories.push(directory)
  const dbPath = join(directory, 'journal.sqlite')
  const db = new Database(dbPath)
  try {
    migrateJournalDomainSchema(db)
    db.exec('BEGIN IMMEDIATE')
    for (let i = 1; i <= 500; i += 1) {
      insertAcceptedSubmission(db, i, {
        dispatchFence: 1,
        handoverFence: i <= 250 ? 1 : null,
        body: messageBody(`pre-switch-${i}`)
      })
    }
    // Late acceptance: handed over before the switch (fence 1), settled at fence 5.
    insertAcceptedSubmission(db, 501, {
      dispatchFence: 5,
      handoverFence: 1,
      body: messageBody('late-acceptance')
    })
    // Accepted command at fence 5: in range, must not consume the handoff.
    insertAcceptedSubmission(db, 502, {
      dispatchFence: 5,
      handoverFence: null,
      body: messageBody('/status', true)
    })
    db.exec('COMMIT')

    const originalPrepare = db.prepare.bind(db)
    let capturedFenceSql: string | undefined
    let capturedFenceArgs: Parameters<ReturnType<Database['prepare']>['iterate']> = []
    let bodyLookupRuns = 0
    const prepareSpy = vi.spyOn(db, 'prepare').mockImplementation((sql: string) => {
      const stmt = originalPrepare(sql)
      if (sql.includes('AS effective_fence')) {
        capturedFenceSql = sql
        const originalIterate = stmt.iterate.bind(stmt)
        stmt.iterate = (...args) => {
          capturedFenceArgs = args
          return originalIterate(...args)
        }
      }
      if (sql.includes('SELECT admission_body_json FROM journal_submission_attempts')) {
        const originalGet = stmt.get.bind(stmt)
        stmt.get = (...args) => {
          bodyLookupRuns += 1
          return originalGet(...args)
        }
      }
      return stmt
    })

    expect(hasAcceptedOrdinarySubmissionAfter(db, target, 5, 6, 'sub:x')).toBe(false)
    prepareSpy.mockRestore()

    expect(capturedFenceSql).toBeDefined()
    const plan = db
      .prepare(`EXPLAIN QUERY PLAN ${capturedFenceSql!}`)
      .all(...capturedFenceArgs)
      .map((row) => String(row.detail))
    expect(
      plan.some((line) =>
        line.includes(
          'USING INDEX journal_submission_accepted_fence (session_id=? AND epoch=? AND <expr>>? AND <expr><?'
        )
      )
    ).toBe(true)
    expect(bodyLookupRuns).toBe(1)

    const ordinaryAtFence5 = insertAcceptedSubmission(db, 503, {
      dispatchFence: 5,
      handoverFence: null,
      body: messageBody('post-switch-ordinary')
    })
    expect(hasAcceptedOrdinarySubmissionAfter(db, target, 5, 6, 'sub:x')).toBe(true)
    expect(hasAcceptedOrdinarySubmissionAfter(db, target, 5, 6, ordinaryAtFence5)).toBe(false)
  } finally {
    db.close()
  }

  // Fallback equivalence when the deferred index has not yet been built on an upgraded database.
  const fallbackDb = new Database(dbPath)
  try {
    fallbackDb.exec('DROP INDEX journal_submission_accepted_fence')
    expect(hasAcceptedOrdinarySubmissionAfter(fallbackDb, target, 5, 6, 'sub:x')).toBe(true)
    expect(hasAcceptedOrdinarySubmissionAfter(fallbackDb, target, 5, 6, 'sub:503')).toBe(false)
    fallbackDb.prepare(`DELETE FROM journal_submission_attempts WHERE item_id='sub:503'`).run()

    fallbackDb.exec('BEGIN IMMEDIATE')
    for (let i = 1; i <= 750; i += 1) {
      insertRejectedSubmission(fallbackDb, 1_000 + i, 5)
    }
    fallbackDb.exec('COMMIT')

    const originalFallbackPrepare = fallbackDb.prepare.bind(fallbackDb)
    let fallbackSql: string | undefined
    let fallbackArgs: Parameters<ReturnType<Database['prepare']>['iterate']> = []
    let fallbackRowsVisited = 0
    let fallbackBodyLookups = 0
    const fallbackSpy = vi.spyOn(fallbackDb, 'prepare').mockImplementation((sql: string) => {
      const stmt = originalFallbackPrepare(sql)
      if (sql.includes('AS effective_fence')) {
        fallbackSql = sql
        const originalIterate = stmt.iterate.bind(stmt)
        stmt.iterate = (...args) => {
          fallbackArgs = args
          const rows = originalIterate(...args)
          return (function* () {
            for (const row of rows) {
              fallbackRowsVisited += 1
              yield row
            }
          })()
        }
      }
      if (sql.includes('SELECT admission_body_json FROM journal_submission_attempts')) {
        const originalGet = stmt.get.bind(stmt)
        stmt.get = (...args) => {
          fallbackBodyLookups += 1
          return originalGet(...args)
        }
      }
      return stmt
    })
    expect(hasAcceptedOrdinarySubmissionAfter(fallbackDb, target, 5, 6, 'sub:x')).toBe(false)
    fallbackSpy.mockRestore()

    expect(fallbackSql).toBeDefined()
    expect(fallbackSql).not.toContain('ORDER BY accepted_sequence DESC')
    const fallbackPlan = fallbackDb
      .prepare(`EXPLAIN QUERY PLAN ${fallbackSql!}`)
      .all(...fallbackArgs)
      .map((row) => String(row.detail))
    expect(
      fallbackPlan.some((line) =>
        line.includes('USING INDEX journal_submission_acceptance (session_id=? AND epoch=?')
      )
    ).toBe(true)
    expect(fallbackPlan.some((line) => line.includes('TEMP B-TREE'))).toBe(false)
    expect(fallbackRowsVisited).toBe(1)
    expect(fallbackBodyLookups).toBe(1)

    // Retired/imported accepted row (current=0) must yield identical booleans on indexed and fallback paths.
    insertAcceptedSubmission(fallbackDb, 504, {
      dispatchFence: 5,
      handoverFence: null,
      body: messageBody('imported-ordinary'),
      current: 0
    })
    expect(hasAcceptedOrdinarySubmissionAfter(fallbackDb, target, 5, 6, 'sub:x')).toBe(true)
    fallbackDb.exec(
      `CREATE INDEX journal_submission_accepted_fence
          ON journal_submission_attempts(session_id, epoch, COALESCE(handover_fence, dispatch_fence))
          WHERE dispatch_state='accepted' AND accepted_sequence IS NOT NULL`
    )
    expect(hasAcceptedOrdinarySubmissionAfter(fallbackDb, target, 5, 6, 'sub:x')).toBe(true)
  } finally {
    fallbackDb.close()
  }
})

it('preserves fallback equivalence when accepted_sequence is out of fence order', () => {
  const directory = mkdtempSync(join(tmpdir(), 'orca-handoff-consumed-ooo-'))
  directories.push(directory)
  const dbPath = join(directory, 'journal.sqlite')
  for (const current of [1, 0] as const) {
    const db = new Database(dbPath)
    try {
      migrateJournalDomainSchema(db)
      db.exec('DELETE FROM journal_submission_attempts; DELETE FROM journal_items;')
      // Older accepted_sequence (10) settled at fence 5, newer accepted_sequence (20) settled at fence 1.
      const fence5Item = insertAcceptedSubmission(db, 10, {
        dispatchFence: 5,
        handoverFence: null,
        body: messageBody(`post-switch-older-seq-${current}`),
        current
      })
      insertAcceptedSubmission(db, 20, {
        dispatchFence: 1,
        handoverFence: null,
        body: messageBody(`pre-switch-newer-seq-${current}`)
      })
      expect(hasAcceptedOrdinarySubmissionAfter(db, target, 5, 6, 'sub:x')).toBe(true)
      expect(hasAcceptedOrdinarySubmissionAfter(db, target, 5, 6, fence5Item)).toBe(false)
    } finally {
      db.close()
    }

    const fallbackDb = new Database(dbPath)
    try {
      fallbackDb.exec('DROP INDEX IF EXISTS journal_submission_accepted_fence')
      expect(hasAcceptedOrdinarySubmissionAfter(fallbackDb, target, 5, 6, 'sub:x')).toBe(true)
      expect(hasAcceptedOrdinarySubmissionAfter(fallbackDb, target, 5, 6, 'sub:10')).toBe(false)
    } finally {
      fallbackDb.close()
    }
  }
})

it('builds journal_submission_accepted_fence on demand when the writer appends a harness-switched divider', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'orca-handoff-consumed-ondemand-'))
  directories.push(directory)
  const dbPath = join(directory, 'journal.sqlite')
  const db = new Database(dbPath)
  try {
    migrateJournalDomainSchema(db)
    db.exec('DROP INDEX journal_submission_accepted_fence')
    db.prepare(
      `INSERT INTO journal_chat_state(workspace_id, session_id, epoch, last_sequence, highest_fence)
        VALUES('workspace', 'chat', 'epoch', 0, 5)`
    ).run()
    insertAcceptedSubmission(db, 1, {
      dispatchFence: 1,
      handoverFence: null,
      body: messageBody('pre-switch')
    })
    expect(
      hasJournalTableIndex(db, 'journal_submission_attempts', 'journal_submission_accepted_fence')
    ).toBe(false)

    const forks = new JournalForkStages(db, directory)
    const executor = new JournalSqlCommand(db, directory, forks)
    const writer = new JournalSqlBatch(db)
    const context: JournalSqlWriteContext = {
      database: db,
      executor,
      forks,
      stateDirectory: directory,
      legacyCustody: undefined,
      destinationCurrent: () => true
    }
    const request: JournalSqlWriteRequest = {
      id: 1,
      command: {
        type: 'write',
        command: {
          target: { ...target, ownerToken: 'owner-1' },
          operation: {
            kind: 'item',
            identity: { provider: 'orca', clientMessageId: 'switch-divider:5' },
            body: {
              kind: 'status',
              presentation: AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION,
              text: 'Switched from Claude to Codex',
              harnessSwitch: { fromAgent: 'claude', toAgent: 'codex' }
            },
            options: { fence: 5, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
          }
        }
      }
    }
    const result = await runJournalSqlWorkerWrites(context, writer, [request], {
      urgent: false,
      readOnly: false,
      fault: undefined
    })
    expect(result.rolledBack).toBe(false)
    expect(result.responses).toEqual([expect.objectContaining({ type: 'committed', id: 1 })])
    expect(
      hasJournalTableIndex(db, 'journal_submission_attempts', 'journal_submission_accepted_fence')
    ).toBe(true)

    const originalPrepare = db.prepare.bind(db)
    let capturedSql: string | undefined
    let capturedArgs: Parameters<ReturnType<Database['prepare']>['iterate']> = []
    const spy = vi.spyOn(db, 'prepare').mockImplementation((sql: string) => {
      const stmt = originalPrepare(sql)
      if (sql.includes('AS effective_fence')) {
        capturedSql = sql
        const originalIterate = stmt.iterate.bind(stmt)
        stmt.iterate = (...args) => {
          capturedArgs = args
          return originalIterate(...args)
        }
      }
      return stmt
    })
    expect(hasAcceptedOrdinarySubmissionAfter(db, target, 5, 6, 'sub:x')).toBe(false)
    spy.mockRestore()

    expect(capturedSql).toBeDefined()
    const plan = db
      .prepare(`EXPLAIN QUERY PLAN ${capturedSql!}`)
      .all(...capturedArgs)
      .map((row) => String(row.detail))
    expect(
      plan.some((line) =>
        line.includes(
          'USING INDEX journal_submission_accepted_fence (session_id=? AND epoch=? AND <expr>>? AND <expr><?'
        )
      )
    ).toBe(true)
  } finally {
    db.close()
  }
})
