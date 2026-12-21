// @orca-isolated-worker -- Suite hooks own the temporary SQL worker bundle.
import {
  existsSync,
  renameSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import Database from '../../../sqlite/sync-database'
import {
  openJournalDatabase,
  runJournalTransaction
} from '../../../native-chat/agent-session-journal/database/journal-database'
import { openJournalDomainDatabase } from '../../../native-chat/agent-session-journal/database/journal-domain-database'
import {
  journalDatabasePath,
  journalDomainDatabasePath
} from '../../../native-chat/agent-session-journal/database/journal-host-database'
import {
  JournalLegacyCustody,
  observeJournalLegacyCustody
} from '../../../native-chat/agent-session-journal/database/journal-legacy-custody'
import { JournalSqlDatabase } from '../../../native-chat/agent-session-journal/database/journal-sql-database'
import {
  insertJournalRow,
  publishJournalSessionEpoch
} from '../../../native-chat/agent-session-journal/durable-rows/journal-row-table'
import { journalSqlRetryRows } from '../../../native-chat/agent-session-journal/journal-sql-retry-rows.test-fixture'
import { v1_4_219Journal } from '../../../native-chat/agent-session-journal/journal-legacy-v1-4-219.test-fixture'
import {
  journalSqlReaderPath,
  journalSqlWorkerPath
} from '../../../native-chat/agent-session-journal/journal-sql-worker-bundle.test-fixture'
import {
  AGENT_SESSION_ATTACHMENT_PART_FILE,
  agentSessionAttachmentStoreRoot
} from '../../../native-chat/agent-session-attachments/agent-session-attachment-references'
import { AgentSessionAttachmentStore } from '../../../native-chat/agent-session-attachments/agent-session-attachment-store'
import { sweepAgentSessionAttachments } from '../../../native-chat/agent-session-attachments/agent-session-attachment-sweep'
import { structuredAgentSessionAttachmentSweepFacts } from './structured-agent-session-attachment-sweep'
import { custodyTestWorker } from '../../../native-chat/agent-session-journal/journal-sql-custody-worker.test-fixture'
import { SqlAgentSessionJournal } from '../../../native-chat/agent-session-journal/journal-sql-store'
import { AgentSessionRecordStore } from '../records/agent-session-record-store'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { encodeAgentSessionRecord } from '../../../../shared/agent-session/lifecycle/records/agent-session-record-stored-form'

const OWNED = '0b6f8a52-4a3e-4c4e-9a59-1d5d1f2b8c01'
const ORPHAN = '7c2d9e10-3f4a-4b5c-8d6e-2f1a0b9c8d02'
const PART = '3e1f0a9b-8c7d-4e6f-a5b4-c3d2e1f0a903'
const REFUSED = '5a4b3c2d-1e0f-4a9b-8c7d-6e5f4a3b2c04'
const OTHER = '5a4b3c2d-1e0f-4a9b-8c7d-6e5f4a3b2c05'
const RACING = '00000000-0000-0000-0000-000000000001'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function profile(): string {
  const root = mkdtempSync(join(tmpdir(), 'orca-attachment-custody-'))
  roots.push(root)
  return root
}

/** An older Orca's writable open of its own journal. */
function original(root: string, write: (db: Database.Database) => void): void {
  const { db } = openJournalDatabase(journalDatabasePath(root))
  try {
    runJournalTransaction(db, () => write(db))
  } finally {
    db.close()
  }
}

function chat(db: Database.Database, sessionId: string): void {
  publishJournalSessionEpoch(db, { sessionId, workspaceId: 'workspace' }, 'epoch')
  db.prepare('INSERT INTO agent_session_records VALUES(?,?)').run(
    sessionId,
    JSON.stringify(
      encodeAgentSessionRecord(
        agentSessionRecordFixture(
          agentSessionLeaseFixture({
            sessionId,
            ownerProcess: null,
            reservedSpawnToken: null,
            claimStatus: 'released'
          })
        )
      )
    )
  )
  db.prepare('INSERT INTO agent_session_tabs VALUES(?,?,?)').run(`tab-${sessionId}`, sessionId, 0)
}

function claim(db: Database.Database, uploadId: string, sessionId: string): void {
  const insert = db.prepare('INSERT INTO agent_session_attachment_claims VALUES(?,?,?)')
  insert.run(uploadId, sessionId, 1)
}

function upload(root: string, uploadId: string, file = 'shot.png'): string {
  const dir = join(agentSessionAttachmentStoreRoot(root), uploadId)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, file), 'bytes')
  // Far past every sweep age.
  age(dir)
  return join(dir, file)
}

function age(dir: string): void {
  utimesSync(dir, new Date(0), new Date(0))
}

function stored(root: string, uploadId: string): boolean {
  return existsSync(join(agentSessionAttachmentStoreRoot(root), uploadId))
}

/** This build's database while no writer has it open. */
function destination<T>(root: string, read: (db: Database.Database) => T): T {
  const db = new Database(journalDomainDatabasePath(root))
  try {
    return read(db)
  } finally {
    db.close()
  }
}

function refuseLegacyClaim(root: string, uploadId: string): void {
  destination(root, (db) =>
    db.exec(`CREATE TRIGGER refuse_legacy_claim BEFORE INSERT ON agent_session_attachment_claims
      WHEN NEW.upload_id='${uploadId}' AND NEW.claimed_at=1
      BEGIN SELECT RAISE(ABORT, 'refused'); END`)
  )
}

function claims(root: string): string[] {
  return destination(root, (db) =>
    db
      .prepare('SELECT upload_id FROM agent_session_attachment_claims ORDER BY upload_id')
      .all()
      .map((row) => String(row.upload_id))
  )
}

function marks(root: string): string[] {
  return destination(root, (db) =>
    db
      .prepare('SELECT upload_id FROM agent_session_attachment_sweeps')
      .all()
      .map((row) => String(row.upload_id))
  )
}

function open(root: string, writerPath = journalSqlWorkerPath()) {
  return JournalSqlDatabase.open(root, {
    writerPath,
    readerPath: journalSqlReaderPath(),
    onMaintenanceError: () => {}
  })
}

function attachments(root: string) {
  return new AgentSessionAttachmentStore(agentSessionAttachmentStoreRoot(root), {
    hasSession: () => true
  })
}

function mark(root: string, uploadId: string): void {
  destination(root, (db) =>
    db.prepare('INSERT INTO agent_session_attachment_sweeps VALUES(?,?)').run(uploadId, 1)
  )
}

/** One writer open of the real SQL worker, then `passes` sweeps against it. */
async function launch(
  root: string,
  passes = 1,
  retained?: () => Promise<ReadonlySet<string> | null>
): Promise<void> {
  const database = await open(root)
  try {
    const store = attachments(root)
    const facts = structuredAgentSessionAttachmentSweepFacts(database, retained)
    for (let pass = 0; pass < passes; pass++) {
      await sweepAgentSessionAttachments(store, facts)
    }
  } finally {
    await database.close()
  }
}

it('touches nothing while the original cannot be read, then cancels a mark its claim reached', async () => {
  const root = profile()
  original(root, (db) => chat(db, 'session-kept'))
  await launch(root, 0)
  upload(root, OWNED)
  upload(root, ORPHAN)
  upload(root, PART, AGENT_SESSION_ATTACHMENT_PART_FILE)
  // A sweep marked the upload, then the older Orca attached it before the removal ran.
  mark(root, OWNED)
  destination(root, (db) => {
    claim(db, OTHER, 'no-chat')
    db.exec(`CREATE TRIGGER refuse_claim BEFORE INSERT ON agent_session_attachment_claims
      WHEN NEW.upload_id='${OWNED}' BEGIN SELECT RAISE(ABORT, 'refused'); END`)
  })
  original(root, (db) => claim(db, OWNED, 'session-kept'))
  const bytes = readFileSync(journalDatabasePath(root))
  writeFileSync(journalDatabasePath(root), Buffer.alloc(bytes.length, 1))

  let reads = 0
  await launch(root, 1, async () => {
    reads++
    return new Set()
  })
  expect(reads).toBe(0)
  expect([OWNED, ORPHAN, PART].map((id) => stored(root, id))).toEqual([true, true, true])
  expect(marks(root)).toEqual([OWNED])
  expect(claims(root)).toEqual([OTHER])

  writeFileSync(journalDatabasePath(root), bytes)
  await launch(root)
  expect([OWNED, ORPHAN, PART].map((id) => stored(root, id))).toEqual([true, false, false])
  const owned = join(agentSessionAttachmentStoreRoot(root), OWNED, 'shot.png')
  expect(readFileSync(owned, 'utf8')).toBe('bytes')
  expect(claims(root)).toEqual([])
  expect(marks(root)).toEqual([])
})

it('keeps source uploads and exact pairs over two sweeps after a later catalog read fails', async () => {
  const root = profile()
  original(root, (db) => chat(db, 'session-kept'))
  await launch(root, 0)
  upload(root, OWNED)
  upload(root, ORPHAN)
  original(root, (db) => {
    chat(db, 'session-later')
    claim(db, OWNED, 'session-later')
    claim(db, OTHER, 'session-later')
    db.exec('ALTER TABLE agent_session_tabs RENAME COLUMN tab_id TO saved_tab_id')
  })
  destination(root, (db) => {
    // The two absent-folder pairs differ only in whether the source has the exact pair.
    claim(db, OTHER, 'session-later')
    claim(db, OTHER, 'other')
    db.exec(`CREATE TRIGGER refuse_claim BEFORE INSERT ON agent_session_attachment_claims
      WHEN NEW.upload_id='${OWNED}' BEGIN SELECT RAISE(ABORT, 'refused'); END`)
  })

  await launch(root, 2)
  expect(stored(root, OWNED)).toBe(true)
  expect(stored(root, ORPHAN)).toBe(false)
  expect(claims(root)).toEqual([OTHER])
  expect(
    destination(root, (db) =>
      db.prepare('SELECT session_id FROM agent_session_attachment_claims').get()
    )
  ).toEqual({ session_id: 'session-later' })
})

it('reaps unrelated uploads when the destination refuses to retain a source claim', async () => {
  const root = profile()
  original(root, (db) => chat(db, 'session-kept'))
  await launch(root, 0)
  upload(root, REFUSED)
  upload(root, ORPHAN)
  destination(root, (db) =>
    db.exec(`CREATE TRIGGER refuse_claim BEFORE INSERT ON agent_session_attachment_claims
      WHEN NEW.upload_id='${REFUSED}' BEGIN SELECT RAISE(ABORT, 'refused'); END`)
  )
  original(root, (db) => {
    chat(db, 'session-joining')
    claim(db, REFUSED, 'session-joining')
  })

  await launch(root, 2)
  expect(claims(root)).toEqual([])
  expect(stored(root, REFUSED)).toBe(true)
  expect(stored(root, ORPHAN)).toBe(false)
})

it('takes a v1.4.219 journal as holding no claims, but not a newer one whose claims table is gone', async () => {
  const historical = profile()
  v1_4_219Journal(journalDatabasePath(historical), 'chat', false)
  upload(historical, ORPHAN)
  await launch(historical)
  expect(stored(historical, ORPHAN)).toBe(false)

  const dropped = profile()
  original(dropped, (db) => {
    chat(db, 'session-kept')
    db.exec('DROP TABLE agent_session_attachment_claims')
  })
  upload(dropped, ORPHAN)
  await launch(dropped)
  expect(stored(dropped, ORPHAN)).toBe(true)
})

it.each(['claim', 'disappearance'])('latches a source %s observed after open', async (change) => {
  const root = profile()
  original(root, (db) => chat(db, 'session-kept'))
  upload(root, OWNED)
  upload(root, ORPHAN)
  const source = journalDatabasePath(root)
  const database = await open(root)
  try {
    if (change === 'claim') {
      original(root, (db) => claim(db, OWNED, 'session-kept'))
    } else {
      renameSync(source, `${source}.moved`)
    }
    const store = attachments(root)
    const facts = structuredAgentSessionAttachmentSweepFacts(database)
    await sweepAgentSessionAttachments(store, facts)
    if (change === 'disappearance') {
      renameSync(`${source}.moved`, source)
    }
    await sweepAgentSessionAttachments(store, facts)
    expect(stored(root, ORPHAN)).toBe(true)
  } finally {
    await database.close()
  }
  await launch(root)
  expect(stored(root, ORPHAN)).toBe(false)
  expect(stored(root, OWNED)).toBe(change === 'claim')
})

it('holds a missing original with a companion but sweeps when absence is definitive', async () => {
  const root = profile()
  const sidecar = `${journalDatabasePath(root)}-wal`
  writeFileSync(sidecar, 'frames')
  upload(root, ORPHAN)
  await launch(root)
  expect(stored(root, ORPHAN)).toBe(true)
  rmSync(sidecar)
  await launch(root)
  expect(stored(root, ORPHAN)).toBe(false)
})

it('uses the published destination and the source rows after a real worker loses publication', async () => {
  const root = profile()
  const winner = join(root, 'winner.db')
  const { db } = openJournalDomainDatabase(winner)
  claim(db, REFUSED, 'winner-only')
  db.close()
  original(root, (source) => {
    chat(source, 'source-only')
    claim(source, OWNED, 'source-only')
  })
  for (const id of [OWNED, REFUSED, ORPHAN]) {
    upload(root, id)
  }
  const database = await open(root, custodyTestWorker(root, { raceWinner: winner }))
  try {
    await sweepAgentSessionAttachments(
      attachments(root),
      structuredAgentSessionAttachmentSweepFacts(database)
    )
    expect([OWNED, REFUSED, ORPHAN].map((id) => stored(root, id))).toEqual([true, true, false])
  } finally {
    await database.close()
  }
})

it('holds a physical claims table without an upload-leading index', async () => {
  const root = profile()
  original(root, (db) => {
    db.exec(`DROP TABLE agent_session_attachment_claims;
      CREATE TABLE agent_session_attachment_claims (
        upload_id TEXT NOT NULL, session_id TEXT NOT NULL, claimed_at INTEGER NOT NULL,
        PRIMARY KEY(session_id, upload_id)
      )`)
  })
  upload(root, ORPHAN)
  await launch(root)
  expect(stored(root, ORPHAN)).toBe(true)
})

it('returns unknown for an upload-only source index and preserves protected claims', async () => {
  const root = profile()
  original(root, (db) => {
    db.exec(`DROP TABLE agent_session_attachment_claims;
      CREATE TABLE agent_session_attachment_claims (
        upload_id TEXT NOT NULL, session_id TEXT NOT NULL, claimed_at INTEGER NOT NULL
      );
      CREATE INDEX idx_upload_only ON agent_session_attachment_claims(upload_id);`)
    claim(db, OWNED, 'session-a')
    claim(db, OWNED, 'session-b')
  })
  const sourcePath = journalDatabasePath(root)
  const custody = new JournalLegacyCustody(sourcePath, observeJournalLegacyCustody(sourcePath))
  expect(custody.startPass()).toBe(false)
  expect(custody.lookup(OWNED)).toBe('unknown')
  expect(custody.lookup(OWNED, 'session-a')).toBe('unknown')
  custody.endPass()

  upload(root, ORPHAN)
  await launch(root, 0)
  expect(claims(root)).toEqual([OWNED, OWNED])
  await launch(root)
  expect(stored(root, ORPHAN)).toBe(true)
  expect(claims(root)).toEqual([OWNED, OWNED])
})

it('keeps the mark and skips prune after a lookup hits SQLITE_BUSY, even after unlock', async () => {
  const root = profile()
  original(root, (db) => {
    chat(db, 'session-kept')
    claim(db, OWNED, 'session-kept')
  })
  const source = new Database(journalDatabasePath(root))
  source.pragma('journal_mode = DELETE')
  await launch(root, 0)
  upload(root, OWNED)
  upload(root, ORPHAN)
  mark(root, OWNED)
  destination(root, (db) => {
    db.prepare('DELETE FROM agent_session_attachment_claims WHERE upload_id=?').run(OWNED)
    claim(db, OTHER, 'no-chat')
  })
  const removed: string[] = []
  const database = await open(root)
  try {
    const facts = structuredAgentSessionAttachmentSweepFacts(database, async () => {
      if (!source.isTransaction) {
        source.exec('BEGIN EXCLUSIVE')
      }
      return new Set()
    })
    await sweepAgentSessionAttachments(attachments(root), {
      ...facts,
      onUploadRemoved: (path) => removed.push(path)
    })
    expect(source.isTransaction).toBe(true)
    source.exec('ROLLBACK')
    await sweepAgentSessionAttachments(
      attachments(root),
      structuredAgentSessionAttachmentSweepFacts(database)
    )
  } finally {
    source.close()
    await database.close()
  }
  expect(removed).toEqual([])
  expect(marks(root)).toEqual([OWNED])
  expect(claims(root)).toContain(OTHER)
  expect(stored(root, ORPHAN)).toBe(true)
})

it('holds stored candidates and resumed marks when item retention is unknown', async () => {
  const root = profile()
  await launch(root, 0)
  upload(root, ORPHAN)
  upload(root, OWNED)
  destination(root, (db) =>
    db.prepare('INSERT INTO agent_session_attachment_sweeps VALUES(?,?)').run(ORPHAN, 1)
  )

  const database = await open(root)
  try {
    const published: string[] = []
    let reads = 0
    const held = structuredAgentSessionAttachmentSweepFacts(database, async () =>
      reads++ === 0 ? null : new Set()
    )
    await sweepAgentSessionAttachments(attachments(root), {
      ...held,
      onUploadRemoved: (dir) => published.push(dir)
    })
    expect(reads).toBe(1)
    expect(published).toEqual([])
    expect([ORPHAN, OWNED].map((id) => stored(root, id))).toEqual([true, true])
    expect(marks(root)).toEqual([ORPHAN])

    await sweepAgentSessionAttachments(attachments(root), held)
    expect(reads).toBe(2)
    expect([ORPHAN, OWNED].map((id) => stored(root, id))).toEqual([false, false])
    expect(marks(root)).toEqual([])
  } finally {
    await database.close()
  }
})

function deterministicUpload(store: AgentSessionAttachmentStore) {
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    vi.setSystemTime(new Date('2025-04-02T12:00:00Z'))
    return store.storeContent(Buffer.from('deterministic image'), '.png')
  } finally {
    vi.useRealTimers()
  }
}

it.each(['stored', 'part-only'])(
  'keeps a legacy upload recreated after open as %s',
  async (shape) => {
    const root = profile()
    const store = attachments(root)
    const path = deterministicUpload(store)
    await store.whenWritten(path)
    const dir = dirname(path)
    const id = basename(dir)
    rmSync(dir, { recursive: true })
    await launch(root, 0)
    refuseLegacyClaim(root, id)
    original(root, (db) => {
      chat(db, 'session-kept')
      claim(db, id, 'session-kept')
    })
    const database = await open(root)
    try {
      expect(deterministicUpload(store)).toBe(path)
      await store.whenWritten(path)
      if (shape === 'part-only') {
        renameSync(path, join(dir, AGENT_SESSION_ATTACHMENT_PART_FILE))
      }
      age(dir)
      await sweepAgentSessionAttachments(
        store,
        structuredAgentSessionAttachmentSweepFacts(database)
      )
      expect(stored(root, id)).toBe(true)
    } finally {
      await database.close()
    }
  }
)

it('keeps a legacy-claimed folder under an uppercase spelling', async (ctx) => {
  const root = profile()
  const path = upload(root, OWNED)
  const uppercase = join(dirname(dirname(path)), OWNED.toUpperCase())
  if (!existsSync(uppercase)) {
    ctx.skip('The upload volume is case-sensitive.')
  }
  renameSync(dirname(path), uppercase)
  await launch(root, 0)
  refuseLegacyClaim(root, OWNED)
  original(root, (db) => {
    chat(db, 'session-kept')
    claim(db, OWNED, 'session-kept')
  })
  await launch(root)
  expect(readFileSync(join(uppercase, 'shot.png'), 'utf8')).toBe('bytes')
})

it('leaves invalid directory names and noncanonical persisted marks alone', async () => {
  const root = profile()
  await launch(root, 0)
  upload(root, 'outside-the-upload-namespace')
  mark(root, 'outside-the-upload-namespace')
  mark(root, OWNED.toUpperCase())
  upload(root, ORPHAN)
  await launch(root)
  expect(stored(root, 'outside-the-upload-namespace')).toBe(true)
  expect(stored(root, ORPHAN)).toBe(false)
  expect(marks(root).sort()).toEqual([OWNED.toUpperCase(), 'outside-the-upload-namespace'])
})

it('rechecks resumed marks after item retention while a migrated goal releases its claim', async () => {
  const root = profile()
  const store = attachments(root)
  const path = deterministicUpload(store)
  await store.whenWritten(path)
  const uploadId = basename(dirname(path))
  original(root, (db) => chat(db, 'session-kept'))
  await launch(root, 0)
  destination(root, (db) => claim(db, uploadId, 'session-kept'))
  rmSync(dirname(path), { recursive: true })
  await launch(root)
  expect(claims(root)).toEqual([])
  destination(root, (db) =>
    db.exec(`CREATE TRIGGER refuse_legacy_claim BEFORE INSERT ON agent_session_attachment_claims
      WHEN NEW.claimed_at=1 BEGIN SELECT RAISE(ABORT, 'refused'); END`)
  )
  original(root, (db) => claim(db, uploadId, 'session-kept'))
  expect(deterministicUpload(store)).toBe(path)
  await store.whenWritten(path)
  age(dirname(path))
  const racingPath = upload(root, RACING)
  upload(root, ORPHAN)
  mark(root, RACING)

  const database = await open(root)
  const journal = await SqlAgentSessionJournal.open({
    database,
    identity: {
      sessionId: 'session-kept',
      workspaceId: 'workspace',
      hostId: 'local',
      agent: 'claude',
      providerHandle: null
    }
  })
  const listed = Promise.withResolvers<void>()
  const allowList = Promise.withResolvers<void>()
  const reading = Promise.withResolvers<void>()
  const allowRead = Promise.withResolvers<void>()
  const published: string[] = []
  const facts = structuredAgentSessionAttachmentSweepFacts(database, async () => {
    reading.resolve()
    await allowRead.promise
    return new Set()
  })
  const sweep = sweepAgentSessionAttachments(store, {
    ...facts,
    listBeingSwept: async () => {
      listed.resolve()
      await allowList.promise
      return facts.listBeingSwept()
    },
    onUploadRemoved: (dir) => published.push(basename(dir))
  })
  try {
    await Promise.race([listed.promise, sweep])
    const identity = { provider: 'orca' as const, clientMessageId: 'thread-goal:failed-set' }
    const body = {
      kind: 'message' as const,
      role: 'user' as const,
      sentAs: 'goal' as const,
      blocks: [{ type: 'image-ref' as const, path }]
    }
    await journal.appendClaimingAttachments(identity, body, {
      fence: 7,
      turnScope: { kind: 'thread' }
    })
    expect(claims(root)).toEqual([uploadId])
    mark(root, uploadId)
    allowList.resolve()
    await Promise.race([reading.promise, sweep])
    await journal.withdrawGoalObjective(identity, { fence: 7 })
    expect(claims(root)).toEqual([])
    // Best-effort claims can land after a mark, as when another write carries existing history.
    await database.effects([
      {
        kind: 'claim',
        claim: {
          sessionId: 'session-kept',
          required: false,
          body: { ...body, blocks: [{ type: 'image-ref', path: racingPath }] },
          now: Date.now()
        }
      }
    ])
    allowRead.resolve()
    await sweep
    await sweepAgentSessionAttachments(store, facts)
    expect(published).toEqual([ORPHAN])
    expect(marks(root)).toEqual([])
    expect(stored(root, uploadId)).toBe(true)
    expect(stored(root, RACING)).toBe(true)
    expect(stored(root, ORPHAN)).toBe(false)
    expect(claims(root)).toEqual([RACING])
  } finally {
    allowList.resolve()
    allowRead.resolve()
    await sweep.catch(() => {})
    await journal.close()
    await database.close()
  }
})

it('retains a legacy upload after deleting its whole chat in the current store', async () => {
  const root = profile()
  original(root, (db) => {
    chat(db, 'session-deleted')
    claim(db, OWNED, 'session-deleted')
  })
  upload(root, OWNED)
  upload(root, ORPHAN)
  const database = await open(root)
  try {
    const store = AgentSessionRecordStore.open({
      journalDatabase: database,
      records: await database.installRecords(),
      hostId: 'local',
      legacySessionTabIds: [],
      deletedChats: [],
      teammateHomeBots: () => []
    })
    expect(store.getRecord('session-deleted')?.lease.claimStatus).toBe('released')
    expect(
      await store.forgetChat({
        chatId: 'session-deleted',
        sessionIds: ['session-deleted'],
        conversations: []
      })
    ).toBe(true)
    expect(store.getRecord('session-deleted')).toBeNull()
    const sweep = structuredAgentSessionAttachmentSweepFacts(database)
    await sweepAgentSessionAttachments(attachments(root), sweep)
    await sweepAgentSessionAttachments(attachments(root), sweep)
    expect(stored(root, OWNED)).toBe(true)
    expect(stored(root, ORPHAN)).toBe(false)
    expect(claims(root)).toEqual([OWNED])
    const source = new Database(journalDatabasePath(root), { readonly: true })
    try {
      expect(
        source.prepare('SELECT upload_id, session_id FROM agent_session_attachment_claims').get()
      ).toEqual({ upload_id: OWNED, session_id: 'session-deleted' })
    } finally {
      source.close()
    }
  } finally {
    await database.close()
  }
})

it.each(['destination-claim', 'legacy-change'])(
  'rechecks candidate custody after item retention when %s lands across the await',
  async (change) => {
    const root = profile()
    original(root, (db) => chat(db, 'session-kept'))
    await launch(root, 0)
    const ownedPath = upload(root, OWNED)
    const database = await open(root)
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    let unknownHolds = 0
    const facts = structuredAgentSessionAttachmentSweepFacts(database, async () => {
      entered.resolve()
      await release.promise
      return new Set()
    })
    const sweep = sweepAgentSessionAttachments(attachments(root), {
      ...facts,
      onLegacyCustodyUnknown: () => {
        unknownHolds++
      }
    })
    try {
      await Promise.race([entered.promise, sweep])
      if (change === 'destination-claim') {
        await database.effects([
          {
            kind: 'claim',
            claim: {
              sessionId: 'session-kept',
              required: true,
              body: {
                kind: 'message',
                role: 'user',
                blocks: [{ type: 'image-ref', path: ownedPath }]
              },
              now: Date.now()
            }
          }
        ])
      } else {
        original(root, (db) => claim(db, OWNED, 'session-kept'))
      }
      release.resolve()
      await sweep
    } finally {
      release.resolve()
      await sweep.catch(() => {})
      await database.close()
    }
    expect(stored(root, OWNED)).toBe(true)
    expect(marks(root)).toEqual([])
    if (change === 'destination-claim') {
      expect(unknownHolds).toBe(0)
      expect(claims(root)).toEqual([OWNED])
    } else {
      expect(unknownHolds).toBe(1)
      expect(claims(root)).toEqual([])
    }
  }
)

it('claims attachments named by legacy queued cards imported at open so the sweep keeps them', async () => {
  const root = profile()
  const ownedPath = upload(root, OWNED)
  upload(root, ORPHAN)
  original(root, (db) => {
    chat(db, 'session-kept')
    for (const row of journalSqlRetryRows(true)) {
      insertJournalRow(db, 'session-kept', row)
    }
    db.prepare(
      `INSERT INTO queued_messages
        (session_id,message_id,position,body_json,fingerprint,created_at,host_instance,state)
        VALUES(?,?,?,?,?,?,?,?)`
    ).run(
      'session-kept',
      'legacy-queued-card',
      1,
      JSON.stringify({
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'image-ref', path: ownedPath }]
      }),
      'fingerprint',
      1000,
      'older-host',
      'waiting'
    )
  })

  const database = await open(root)
  try {
    const journal = await SqlAgentSessionJournal.open({
      database,
      identity: {
        sessionId: 'session-kept',
        workspaceId: 'workspace',
        hostId: 'local',
        agent: 'claude',
        providerHandle: null
      }
    })
    const queued = await journal.queuedMessages.list()
    expect(queued.map((card) => card.messageId)).toContain('legacy-queued-card')
    const swept = await sweepAgentSessionAttachments(
      attachments(root),
      structuredAgentSessionAttachmentSweepFacts(database)
    )
    expect(swept.removed.map((dir) => basename(dir))).toEqual([ORPHAN])
  } finally {
    await database.close()
  }

  expect(claims(root)).toEqual([OWNED])
  expect(stored(root, OWNED)).toBe(true)
  expect(stored(root, ORPHAN)).toBe(false)
})
