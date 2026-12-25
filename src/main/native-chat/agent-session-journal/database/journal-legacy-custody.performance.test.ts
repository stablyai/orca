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
import { dirname, join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { AgentSessionAttachmentStore } from '../../agent-session-attachments/agent-session-attachment-store'
import { agentSessionAttachmentStoreRoot } from '../../agent-session-attachments/agent-session-attachment-references'
import {
  startAgentSessionAttachmentSweeps,
  sweepAgentSessionAttachments
} from '../../agent-session-attachments/agent-session-attachment-sweep'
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
import {
  journalSqlReaderPath,
  journalSqlWorkerPath
} from '../sql-writer/journal-sql-worker-bundle.test-fixture'
import { custodyTestWorker } from '../sql-writer/journal-sql-custody-worker.test-fixture'
import { SqlAgentSessionJournal } from '../store/journal-sql-store'
import { JournalSqlDatabase } from './journal-sql-database'

const OWNED = '0b6f8a52-4a3e-4c4e-9a59-1d5d1f2b8c01'
const ORPHAN = '7c2d9e10-3f4a-4b5c-8d6e-2f1a0b9c8d02'
const PRUNABLE = '5a4b3c2d-1e0f-4a9b-8c7d-6e5f4a3b2c04'
const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function profile(count: number) {
  const root = mkdtempSync(join(tmpdir(), 'orca-legacy-custody-perf-'))
  roots.push(root)
  const source = journalDatabasePath(root)
  const legacy = openJournalDatabase(source).db
  try {
    const insert = legacy.prepare('INSERT INTO agent_session_attachment_claims VALUES(?,?,?)')
    runJournalTransaction(legacy, () => {
      insert.run(OWNED, 'source-chat', 1)
      for (let index = 1; index < count; index++) {
        insert.run(`upload-${index}`, 'source-chat', 1)
      }
    })
  } finally {
    legacy.close()
  }
  // Start with an already reconciled destination so the count covers the pass, not migration.
  const current = openJournalDomainDatabase(journalDomainDatabasePath(root)).db
  try {
    const meta = current.prepare('INSERT INTO agent_session_store_meta VALUES (?, ?)')
    meta.run(JOURNAL_LEGACY_REVISIONS_KEPT, '1')
    meta.run(
      JOURNAL_LEGACY_SOURCE_RECEIPT,
      JSON.stringify(captureJournalLegacySourceReceipt(source))
    )
    current
      .prepare('INSERT INTO agent_session_attachment_claims VALUES (?, ?, ?)')
      .run(PRUNABLE, 'missing-chat', 1)
  } finally {
    current.close()
  }
  const trace = join(root, 'operations.log')
  const writerPath = custodyTestWorker(root, { source, trace })
  return {
    root,
    trace,
    open: () =>
      JournalSqlDatabase.open(root, {
        writerPath,
        readerPath: journalSqlReaderPath(),
        onMaintenanceError: () => {}
      })
  }
}

it.each([40_000, 400_000])(
  'uses one source open and two indexed seeks across %i source claims',
  async (count) => {
    const fixture = profile(count)
    const database = await fixture.open()
    try {
      // A fork already holds source custody when the sweep's read-only effects run.
      await database.serialize('fork-source', (writer) =>
        writer.maintain({ kind: 'fork-source-hold', sessionId: 'fork-source' })
      )
      writeFileSync(fixture.trace, '')
      const sweep = structuredAgentSessionAttachmentSweepFacts(database)
      expect(await sweep.legacyCustodyKnown()).toBe(true)
      expect(await sweep.candidate(OWNED, 0, false)).toBe('protected')
      expect(await sweep.resume(ORPHAN)).toBe('unclaimed')
      await sweep.endLegacyCustody(false)
      expect(readFileSync(fixture.trace, 'utf8').trim().split('\n')).toEqual([
        'open',
        'seek',
        'seek',
        'close'
      ])
    } finally {
      await database.close()
    }
  },
  20_000
)

it('closes the source on stop during an item read and takes a fresh anchor on reopen', async () => {
  const fixture = profile(1)
  const { root, trace } = fixture
  const store = new AgentSessionAttachmentStore(agentSessionAttachmentStoreRoot(root), {
    hasSession: () => true
  })
  const path = join(store.rootDir, ORPHAN, 'image.png')
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, 'bytes')
  utimesSync(dirname(path), new Date(0), new Date(0))
  const database = await fixture.open()
  const journal = await SqlAgentSessionJournal.open({
    database,
    identity: {
      sessionId: 'sending',
      workspaceId: 'workspace',
      hostId: 'local',
      agent: 'claude',
      providerHandle: null
    }
  })
  writeFileSync(trace, '')
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const closed = Promise.withResolvers<void>()
  const facts = structuredAgentSessionAttachmentSweepFacts(database, async () => {
    entered.resolve()
    await release.promise
    return new Set()
  })
  const sweeper = startAgentSessionAttachmentSweeps(
    store,
    {
      ...facts,
      endLegacyCustody: async (unknown) => {
        await facts.endLegacyCustody(unknown)
        closed.resolve()
      }
    },
    {
      initialDelayMs: 0,
      intervalMs: 6 * 60 * 60 * 1000,
      onError: (error) => entered.reject(error)
    }
  )
  try {
    await entered.promise
    const sent = journal.holdSending()
    try {
      await journal.appendItem(
        { provider: 'orca', clientMessageId: 'urgent' },
        { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'during the sweep' }] },
        { fence: 1, turnScope: { kind: 'thread' } }
      )
      expect(journal.cursor().sequence).toBeGreaterThan(0)
    } finally {
      sent()
    }
    sweeper.stop()
    await closed.promise
    expect(
      readFileSync(trace, 'utf8')
        .trim()
        .split('\n')
        .filter((line) => line !== 'fork snapshot')
    ).toEqual(['open', 'seek', 'close'])
    release.resolve()
  } finally {
    sweeper.stop()
    release.resolve()
    await journal.close()
    await database.close()
  }
  expect(readFileSync(path, 'utf8')).toBe('bytes')
  const db = openJournalDomainDatabase(journalDomainDatabasePath(root)).db
  try {
    expect(
      db.prepare('SELECT 1 FROM agent_session_attachment_claims WHERE upload_id=?').get(PRUNABLE)
    ).toBeDefined()
  } finally {
    db.close()
  }
  const changedSource = openJournalDatabase(journalDatabasePath(root)).db
  try {
    changedSource
      .prepare('DELETE FROM agent_session_attachment_claims WHERE upload_id=?')
      .run(OWNED)
  } finally {
    changedSource.close()
  }
  const reopened = await fixture.open()
  try {
    writeFileSync(trace, '')
    const facts = structuredAgentSessionAttachmentSweepFacts(reopened)
    expect(await facts.legacyCustodyKnown()).toBe(true)
    expect(await facts.candidate(OWNED, 0, false)).toBe('unclaimed')
    await facts.endLegacyCustody(false)
    expect(readFileSync(trace, 'utf8').trim().split('\n')).toEqual(['open', 'seek', 'close'])
    expect(existsSync(path)).toBe(true)
  } finally {
    await reopened.close()
  }
})

it.each([10, 100])(
  'skips item-mail retention reads for %i already-claimed aged uploads',
  async (count) => {
    const root = mkdtempSync(join(tmpdir(), 'orca-custody-preflight-'))
    roots.push(root)
    const store = new AgentSessionAttachmentStore(agentSessionAttachmentStoreRoot(root), {
      hasSession: () => true
    })
    const claimedIds: string[] = []
    const current = openJournalDomainDatabase(journalDomainDatabasePath(root)).db
    try {
      const insertClaim = current.prepare(
        'INSERT INTO agent_session_attachment_claims VALUES (?, ?, ?)'
      )
      runJournalTransaction(current, () => {
        current.prepare('INSERT INTO agent_session_records VALUES (?, ?)').run('session-kept', '{}')
        for (let i = 0; i < count; i++) {
          const uploadId = `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`
          claimedIds.push(uploadId)
          insertClaim.run(uploadId, 'session-kept', 1)
          const dir = join(store.rootDir, uploadId)
          mkdirSync(dir, { recursive: true })
          writeFileSync(join(dir, 'shot.png'), 'bytes')
          utimesSync(dir, new Date(0), new Date(0))
        }
      })
    } finally {
      current.close()
    }
    const database = await JournalSqlDatabase.open(root, {
      writerPath: journalSqlWorkerPath(),
      readerPath: journalSqlReaderPath(),
      onMaintenanceError: () => {}
    })
    try {
      let retentionReads = 0
      const pendingMailId = '11111111-1111-4111-8111-000000000001'
      const facts = structuredAgentSessionAttachmentSweepFacts(database, async () => {
        retentionReads++
        return new Set([pendingMailId])
      })
      await sweepAgentSessionAttachments(store, facts)
      expect(retentionReads).toBe(0)
      for (const id of claimedIds) {
        expect(existsSync(join(store.rootDir, id, 'shot.png'))).toBe(true)
      }

      for (const id of [pendingMailId, ORPHAN]) {
        const dir = join(store.rootDir, id)
        mkdirSync(dir, { recursive: true })
        writeFileSync(join(dir, 'shot.png'), 'bytes')
        utimesSync(dir, new Date(0), new Date(0))
      }
      await sweepAgentSessionAttachments(store, facts)
      expect(retentionReads).toBe(1)
      expect(existsSync(join(store.rootDir, pendingMailId, 'shot.png'))).toBe(true)
      expect(existsSync(join(store.rootDir, ORPHAN))).toBe(false)
      for (const id of claimedIds) {
        expect(existsSync(join(store.rootDir, id, 'shot.png'))).toBe(true)
      }
    } finally {
      await database.close()
    }
  },
  20_000
)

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

// Guards PR #51545: failed bulk retention still retries per chat and previously refused claims stay isolated without duplicating newly retained claims.
it('retries unretained claims on bulk refusal and skips duplicate inserts for mixed refused passes', () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-reconcile-claims-control-'))
  roots.push(root)
  const source = journalDatabasePath(root)
  const legacy = openJournalDatabase(source).db
  const current = openJournalDomainDatabase(journalDomainDatabasePath(root)).db
  try {
    legacy
      .prepare('INSERT INTO agent_session_records VALUES(?,?)')
      .run('existing', JSON.stringify({ sessionId: 'existing', lease: { sessionId: 'existing' } }))
    legacy.pragma('wal_checkpoint(TRUNCATE)')
    expect(reconcileJournalLegacySource(root, current)).toBeDefined()

    current.exec(`CREATE TRIGGER refuse_claim BEFORE INSERT ON agent_session_attachment_claims
      WHEN NEW.upload_id='upload-refused' BEGIN SELECT RAISE(ABORT,'upload unavailable'); END`)
    runJournalTransaction(legacy, () => {
      for (const id of ['chat-ok', 'chat-refused']) {
        legacy
          .prepare('INSERT INTO agent_session_records VALUES(?,?)')
          .run(id, JSON.stringify({ sessionId: id, lease: { sessionId: id } }))
      }
      const insert = legacy.prepare('INSERT INTO agent_session_attachment_claims VALUES(?,?,?)')
      insert.run('upload-ok', 'chat-ok', 100)
      insert.run('upload-refused', 'chat-refused', 100)
      insert.run('upload-salvaged', 'chat-refused', 100)
      insert.run('upload-claim-only', 'claim-only-ok', 100)
    })
    legacy.pragma('wal_checkpoint(TRUNCATE)')

    expect(reconcileJournalLegacySource(root, current)).toBeUndefined()
    expect(
      current
        .prepare('SELECT upload_id FROM agent_session_attachment_claims ORDER BY upload_id')
        .all()
        .map((row) => String(row.upload_id))
    ).toEqual(['upload-claim-only', 'upload-ok', 'upload-salvaged'])

    runJournalTransaction(legacy, () => {
      legacy
        .prepare('INSERT INTO agent_session_records VALUES(?,?)')
        .run(
          'chat-after',
          JSON.stringify({ sessionId: 'chat-after', lease: { sessionId: 'chat-after' } })
        )
      const insert = legacy.prepare('INSERT INTO agent_session_attachment_claims VALUES(?,?,?)')
      insert.run('upload-after', 'chat-after', 200)
      insert.run('upload-claim-only-after', 'claim-only-after', 200)
    })
    legacy.pragma('wal_checkpoint(TRUNCATE)')

    const counter = countDestinationClaimSql(current)
    expect(reconcileJournalLegacySource(root, current)).toBeUndefined()
    expect(counter.counts()).toEqual({
      claimSelects: 6,
      claimInserts: 2,
      transactions: 3
    })
    expect(
      current
        .prepare('SELECT upload_id FROM agent_session_attachment_claims ORDER BY upload_id')
        .all()
        .map((row) => String(row.upload_id))
    ).toEqual([
      'upload-after',
      'upload-claim-only',
      'upload-claim-only-after',
      'upload-ok',
      'upload-salvaged'
    ])
  } finally {
    legacy.close()
    current.close()
  }
})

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

// Guards PR #51545: locally protected aged uploads return protected from destination claims without legacy SELECTs or metadata stats.
it.each([10, 100])(
  'skips legacy custody I/O for %i locally protected aged uploads and preserves unclaimed and source-protected controls',
  async (count) => {
    const root = mkdtempSync(join(tmpdir(), 'orca-local-protected-custody-perf-'))
    roots.push(root)
    const source = journalDatabasePath(root)
    const legacy = openJournalDatabase(source).db
    try {
      legacy
        .prepare('INSERT INTO agent_session_attachment_claims VALUES(?,?,?)')
        .run(OWNED, 'source-chat', 1)
    } finally {
      legacy.close()
    }
    const store = new AgentSessionAttachmentStore(agentSessionAttachmentStoreRoot(root), {
      hasSession: () => true
    })
    const localIds: string[] = []
    const current = openJournalDomainDatabase(journalDomainDatabasePath(root)).db
    try {
      const meta = current.prepare('INSERT INTO agent_session_store_meta VALUES (?, ?)')
      meta.run(JOURNAL_LEGACY_REVISIONS_KEPT, '1')
      meta.run(
        JOURNAL_LEGACY_SOURCE_RECEIPT,
        JSON.stringify(captureJournalLegacySourceReceipt(source))
      )
      const insertClaim = current.prepare(
        'INSERT INTO agent_session_attachment_claims VALUES (?, ?, ?)'
      )
      runJournalTransaction(current, () => {
        current.prepare('INSERT INTO agent_session_records VALUES (?, ?)').run('session-kept', '{}')
        for (let i = 0; i < count; i++) {
          const uploadId = `22222222-2222-4222-8222-${String(i + 1).padStart(12, '0')}`
          localIds.push(uploadId)
          insertClaim.run(uploadId, 'session-kept', 1)
          const dir = join(store.rootDir, uploadId)
          mkdirSync(dir, { recursive: true })
          writeFileSync(join(dir, 'shot.png'), 'bytes')
          utimesSync(dir, new Date(0), new Date(0))
        }
      })
    } finally {
      current.close()
    }
    const trace = join(root, 'operations.log')
    const writerPath = custodyTestWorker(root, { source, trace, traceStats: true })
    const database = await JournalSqlDatabase.open(root, {
      writerPath,
      readerPath: journalSqlReaderPath(),
      onMaintenanceError: () => {}
    })
    const countEvents = (event: string) =>
      readFileSync(trace, 'utf8')
        .trim()
        .split('\n')
        .filter((line) => line === event).length
    try {
      let retentionReads = 0
      const facts = structuredAgentSessionAttachmentSweepFacts(database, async () => {
        retentionReads++
        return new Set()
      })
      writeFileSync(trace, '')
      await sweepAgentSessionAttachments(store, facts)
      expect(retentionReads).toBe(0)
      expect(countEvents('seek')).toBe(0)
      expect(countEvents('stat')).toBe(9)
      for (const id of localIds) {
        expect(existsSync(join(store.rootDir, id, 'shot.png'))).toBe(true)
      }

      for (const id of [OWNED, ORPHAN]) {
        const dir = join(store.rootDir, id)
        mkdirSync(dir, { recursive: true })
        writeFileSync(join(dir, 'shot.png'), 'bytes')
        utimesSync(dir, new Date(0), new Date(0))
      }
      writeFileSync(trace, '')
      await sweepAgentSessionAttachments(store, facts)
      expect(countEvents('seek')).toBe(3)
      expect(existsSync(join(store.rootDir, OWNED, 'shot.png'))).toBe(true)
      expect(existsSync(join(store.rootDir, ORPHAN))).toBe(false)
      for (const id of localIds) {
        expect(existsSync(join(store.rootDir, id, 'shot.png'))).toBe(true)
      }

      const mutated = openJournalDatabase(source).db
      try {
        mutated
          .prepare('INSERT INTO agent_session_attachment_claims VALUES(?,?,?)')
          .run('33333333-3333-4333-8333-000000000001', 'source-chat', 2)
      } finally {
        mutated.close()
      }
      const heldDir = join(store.rootDir, PRUNABLE)
      mkdirSync(heldDir, { recursive: true })
      writeFileSync(join(heldDir, 'shot.png'), 'bytes')
      utimesSync(heldDir, new Date(0), new Date(0))
      await sweepAgentSessionAttachments(store, facts)
      expect(existsSync(join(heldDir, 'shot.png'))).toBe(true)
    } finally {
      await database.close()
    }
  },
  20_000
)

// Guards PR #51545: sweep preflights retention only while unresolved, avoiding N-1 redundant preflights after retention is cached.
it.each([10, 100])(
  'runs one preflight, one retention inventory, and %i final marks for aged unclaimed uploads',
  async (count) => {
    const root = mkdtempSync(join(tmpdir(), 'orca-preflight-cache-perf-'))
    roots.push(root)
    const store = new AgentSessionAttachmentStore(agentSessionAttachmentStoreRoot(root), {
      hasSession: () => true
    })
    const retainedId = '44444444-4444-4444-8444-000000000001'
    const unclaimedIds: string[] = []
    for (let i = 0; i < count; i++) {
      const id = `55555555-5555-4555-8555-${String(i + 1).padStart(12, '0')}`
      unclaimedIds.push(id)
      const dir = join(store.rootDir, id)
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'shot.png'), 'bytes')
      utimesSync(dir, new Date(0), new Date(0))
    }
    const retainedDir = join(store.rootDir, retainedId)
    mkdirSync(retainedDir, { recursive: true })
    writeFileSync(join(retainedDir, 'shot.png'), 'bytes')
    utimesSync(retainedDir, new Date(0), new Date(0))

    const database = await JournalSqlDatabase.open(root, {
      writerPath: journalSqlWorkerPath(),
      readerPath: journalSqlReaderPath(),
      onMaintenanceError: () => {}
    })
    try {
      let preflights = 0
      let marks = 0
      let retentionReads = 0
      const wrap = (readRetention: () => Promise<ReadonlySet<string> | null>) => {
        const base = structuredAgentSessionAttachmentSweepFacts(database, async () => {
          retentionReads++
          return readRetention()
        })
        return {
          ...base,
          candidate: async (uploadId: string, now: number, mark: boolean) => {
            if (mark) {
              marks++
            } else {
              preflights++
            }
            return base.candidate(uploadId, now, mark)
          }
        }
      }

      await sweepAgentSessionAttachments(
        store,
        wrap(async () => new Set([retainedId]))
      )
      expect({ preflights, retentionReads, marks }).toEqual({
        preflights: 1,
        retentionReads: 1,
        marks: count
      })
      expect(existsSync(join(retainedDir, 'shot.png'))).toBe(true)
      for (const id of unclaimedIds) {
        expect(existsSync(join(store.rootDir, id))).toBe(false)
      }

      const extraIds = [0, 1, 2].map(
        (i) => `66666666-6666-4666-8666-${String(i + 1).padStart(12, '0')}`
      )
      for (const id of extraIds) {
        const dir = join(store.rootDir, id)
        mkdirSync(dir, { recursive: true })
        writeFileSync(join(dir, 'shot.png'), 'bytes')
        utimesSync(dir, new Date(0), new Date(0))
      }
      preflights = 0
      marks = 0
      retentionReads = 0
      await sweepAgentSessionAttachments(
        store,
        wrap(async () => null)
      )
      expect({ preflights, retentionReads, marks }).toEqual({
        preflights: 1,
        retentionReads: 1,
        marks: 0
      })
      for (const id of extraIds) {
        expect(existsSync(join(store.rootDir, id, 'shot.png'))).toBe(true)
      }

      const controller = new AbortController()
      preflights = 0
      marks = 0
      retentionReads = 0
      await sweepAgentSessionAttachments(
        store,
        wrap(async () => {
          controller.abort()
          return new Set()
        }),
        8 * 24 * 60 * 60 * 1000,
        () => controller.signal.aborted,
        controller.signal
      )
      expect({ preflights, retentionReads, marks }).toEqual({
        preflights: 1,
        retentionReads: 1,
        marks: 0
      })
      for (const id of extraIds) {
        expect(existsSync(join(store.rootDir, id, 'shot.png'))).toBe(true)
      }
    } finally {
      await database.close()
    }
  },
  20_000
)
