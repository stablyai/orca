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
import { JOURNAL_LEGACY_REVISIONS_KEPT } from './journal-legacy-reconcile'
import { JOURNAL_LEGACY_SOURCE_RECEIPT } from './journal-legacy-source-receipt'
import { captureJournalLegacySourceReceipt } from './journal-legacy-source-capture'
import {
  journalSqlReaderPath,
  journalSqlWorkerPath
} from '../journal-sql-worker-bundle.test-fixture'
import { custodyTestWorker } from '../journal-sql-custody-worker.test-fixture'
import { SqlAgentSessionJournal } from '../journal-sql-store'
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
        current
          .prepare('INSERT INTO agent_session_records VALUES (?, ?)')
          .run('session-kept', '{}')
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
