// @orca-isolated-worker -- Suite hooks own the temporary SQL worker bundle.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { AgentSessionAttachmentStore } from '../../agent-session-attachments/agent-session-attachment-store'
import { agentSessionAttachmentStoreRoot } from '../../agent-session-attachments/agent-session-attachment-references'
import { sweepAgentSessionAttachments } from '../../agent-session-attachments/agent-session-attachment-sweep'
import { structuredAgentSessionAttachmentSweepFacts } from '../../../runtime/agent-session/installation/structured-agent-session-attachment-sweep'
import { openJournalDatabase, runJournalTransaction } from './journal-database'
import { openJournalDomainDatabase } from './journal-domain-database'
import { journalDatabasePath, journalDomainDatabasePath } from './journal-host-database'
import {
  JOURNAL_LEGACY_REVISIONS_KEPT,
  reconcileJournalLegacySource
} from './journal-legacy-reconcile'
import { JOURNAL_LEGACY_SOURCE_RECEIPT } from './journal-legacy-source-receipt'
import { captureJournalLegacySourceReceipt } from './journal-legacy-source-capture'
import { journalSqlReaderPath } from '../sql-writer/journal-sql-worker-bundle.test-fixture'
import { custodyTestWorker } from '../sql-writer/journal-sql-custody-worker.test-fixture'
import { JournalSqlDatabase } from './journal-sql-database'

const OWNED = '0b6f8a52-4a3e-4c4e-9a59-1d5d1f2b8c01'
const ORPHAN = '7c2d9e10-3f4a-4b5c-8d6e-2f1a0b9c8d02'
const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function countDestinationClaimSql(db: ReturnType<typeof openJournalDomainDatabase>['db']) {
  let claimSelects = 0
  let claimInserts = 0
  let transactions = 0
  const wrapped = new WeakSet<object>()
  const origPrepare = db.prepare.bind(db)
  const origExec = db.exec.bind(db)
  db.exec = (sql: string) => {
    if (/^\s*BEGIN\b/i.test(sql)) {
      transactions++
    }
    return origExec(sql)
  }
  db.prepare = (sql: string) => {
    const stmt = origPrepare(sql)
    if (!wrapped.has(stmt) && /\bagent_session_attachment_claims\b/i.test(sql)) {
      wrapped.add(stmt)
      if (/^\s*SELECT\b/i.test(sql)) {
        const origGet = stmt.get.bind(stmt)
        stmt.get = (...args) => {
          claimSelects++
          return origGet(...args)
        }
      } else if (/^\s*INSERT\b/i.test(sql)) {
        const origRun = stmt.run.bind(stmt)
        stmt.run = (...args) => {
          claimInserts++
          return origRun(...args)
        }
      }
    }
    return stmt
  }
  return {
    counts: () => ({ claimSelects, claimInserts, transactions }),
    reset: () => {
      claimSelects = 0
      claimInserts = 0
      transactions = 0
    }
  }
}

// Guards PR #51545: changed-source reconciliation checks and inserts each missing claim once without duplicate inserts or per-chat claim-only transactions.
it.each([100, 1_000])(
  'retains %i changed-source claims once without duplicate inserts or claim-only transactions',
  (count) => {
    const root = mkdtempSync(join(tmpdir(), 'orca-reconcile-claims-perf-'))
    roots.push(root)
    const source = journalDatabasePath(root)
    const legacy = openJournalDatabase(source).db
    const current = openJournalDomainDatabase(journalDomainDatabasePath(root)).db
    try {
      legacy
        .prepare('INSERT INTO agent_session_records VALUES(?,?)')
        .run(
          'existing',
          JSON.stringify({ sessionId: 'existing', lease: { sessionId: 'existing' } })
        )
      legacy.pragma('wal_checkpoint(TRUNCATE)')
      expect(reconcileJournalLegacySource(root, current)).toBeDefined()

      runJournalTransaction(legacy, () => {
        legacy
          .prepare('INSERT INTO agent_session_records VALUES(?,?)')
          .run(
            'new-chat',
            JSON.stringify({ sessionId: 'new-chat', lease: { sessionId: 'new-chat' } })
          )
        const insert = legacy.prepare('INSERT INTO agent_session_attachment_claims VALUES(?,?,?)')
        for (let i = 0; i < count - 10; i++) {
          insert.run(`upload-existing-${i}`, 'existing', 100)
        }
        for (let i = 0; i < 5; i++) {
          insert.run(`upload-new-${i}`, 'new-chat', 100)
          insert.run(`upload-claim-only-${i}`, `claim-only-${i}`, 100)
        }
      })
      legacy.pragma('wal_checkpoint(TRUNCATE)')

      const counter = countDestinationClaimSql(current)
      expect(reconcileJournalLegacySource(root, current)).toBeDefined()
      expect(counter.counts()).toEqual({
        claimSelects: count,
        claimInserts: count,
        transactions: 3
      })
      expect(
        current.prepare('SELECT COUNT(*) AS count FROM agent_session_attachment_claims').get()
      ).toEqual({ count })
    } finally {
      legacy.close()
      current.close()
    }
  }
)

// Guards PR #51545: noncanonical upload-only source index returns unknown without scanning source pairs or pruning protected claims.
it('rejects a noncanonical upload-only source index without scanning pairs or pruning claims', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-upload-only-custody-perf-'))
  roots.push(root)
  const source = journalDatabasePath(root)
  const legacy = openJournalDatabase(source).db
  try {
    legacy.exec(`DROP TABLE agent_session_attachment_claims;
      CREATE TABLE agent_session_attachment_claims (
        upload_id TEXT NOT NULL, session_id TEXT NOT NULL, claimed_at INTEGER NOT NULL
      );
      CREATE INDEX idx_upload_only ON agent_session_attachment_claims(upload_id);`)
    const insert = legacy.prepare('INSERT INTO agent_session_attachment_claims VALUES(?,?,?)')
    runJournalTransaction(legacy, () => {
      for (let i = 0; i < 10; i++) {
        insert.run(OWNED, `shared-session-${i}`, 1)
      }
    })
  } finally {
    legacy.close()
  }
  const current = openJournalDomainDatabase(journalDomainDatabasePath(root)).db
  try {
    const meta = current.prepare('INSERT INTO agent_session_store_meta VALUES (?, ?)')
    meta.run(JOURNAL_LEGACY_REVISIONS_KEPT, '1')
    meta.run(
      JOURNAL_LEGACY_SOURCE_RECEIPT,
      JSON.stringify(captureJournalLegacySourceReceipt(source))
    )
    const insert = current.prepare('INSERT INTO agent_session_attachment_claims VALUES (?, ?, ?)')
    runJournalTransaction(current, () => {
      for (let i = 0; i < 10; i++) {
        insert.run(OWNED, `shared-session-${i}`, 1)
      }
    })
  } finally {
    current.close()
  }
  const store = new AgentSessionAttachmentStore(agentSessionAttachmentStoreRoot(root), {
    hasSession: () => true
  })
  const orphanDir = join(store.rootDir, ORPHAN)
  mkdirSync(orphanDir, { recursive: true })
  writeFileSync(join(orphanDir, 'shot.png'), 'bytes')
  utimesSync(orphanDir, new Date(0), new Date(0))

  const trace = join(root, 'operations.log')
  const writerPath = custodyTestWorker(root, { source, trace })
  const database = await JournalSqlDatabase.open(root, {
    writerPath,
    readerPath: journalSqlReaderPath(),
    onMaintenanceError: () => {}
  })
  try {
    writeFileSync(trace, '')
    const sweep = structuredAgentSessionAttachmentSweepFacts(database)
    await sweepAgentSessionAttachments(store, sweep)
    expect(readFileSync(trace, 'utf8').trim().split('\n')).toEqual(['open', 'close'])
    expect(existsSync(join(orphanDir, 'shot.png'))).toBe(true)
  } finally {
    await database.close()
  }
  const after = openJournalDomainDatabase(journalDomainDatabasePath(root)).db
  try {
    expect(
      after.prepare('SELECT COUNT(*) AS count FROM agent_session_attachment_claims').get()
    ).toEqual({ count: 10 })
  } finally {
    after.close()
  }
})
