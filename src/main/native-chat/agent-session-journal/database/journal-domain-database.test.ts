import { createHash } from 'node:crypto'
import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import type * as NodeFs from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import Database from '../../../sqlite/sync-database'
import {
  createJournalTablesSql,
  createAgentSessionRecordTablesSql
} from './journal-database-schema'
import { openJournalDatabase, runJournalTransaction } from './journal-database'
import { openJournalLegacySource } from './journal-legacy-source'
import { journalDatabasePath, journalDomainDatabasePath } from './journal-host-database'
import { insertJournalRow, publishJournalSessionEpoch } from '../durable-rows/journal-row-table'
import { journalSqlRetryRows } from '../legacy-retirement/journal-sql-retry-rows.test-fixture'
import { prepareJournalDomainImport } from '../journal-domain-import'
import { applyJournalSqlMaintenance } from '../journal-sql-maintenance'
import {
  initializeJournalDomainDatabase,
  openJournalDomainDatabase
} from './journal-domain-database'
import { readMailWithdrawal } from '../writing/mail-withdrawal-receipts'
import { structuredAgentSessionPayloadFingerprint } from '#shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { migrateJournalDomainSchema } from './journal-domain-schema'
import { JOURNAL_DOMAIN_SCHEMA_001 } from './journal-domain-schema-001'

// Termux under proot --link2symlink: a link's backing file stays in its source's folder and both names point at it.
const fsFaults = vi.hoisted(() => ({
  prootLinks: false,
  linkError: '',
  linkSources: [] as string[]
}))
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>()
  const path = await import('node:path')
  return {
    ...actual,
    linkSync: (existing: NodeFs.PathLike, target: NodeFs.PathLike) => {
      fsFaults.linkSources.push(String(existing))
      if (fsFaults.linkError) {
        throw Object.assign(new Error(`${fsFaults.linkError}: injected`), {
          code: fsFaults.linkError
        })
      }
      if (!fsFaults.prootLinks) {
        return actual.linkSync(existing, target)
      }
      const backing = path.join(
        path.dirname(String(existing)),
        `.l2s.${path.basename(String(existing))}`
      )
      actual.renameSync(existing, backing)
      actual.symlinkSync(backing, existing)
      actual.symlinkSync(backing, target)
    }
  }
})

const cleanup: (() => void)[] = []
afterEach(() => {
  vi.restoreAllMocks()
  Object.assign(fsFaults, { prootLinks: false, linkError: '', linkSources: [] })
  for (const close of cleanup.splice(0).toReversed()) {
    close()
  }
})

function directory(): string {
  const path = mkdtempSync(join(tmpdir(), 'orca-domain-database-'))
  cleanup.push(() => rmSync(path, { recursive: true, force: true }))
  return path
}

function open(filename: string): Database.Database {
  const { db, readOnly } = openJournalDomainDatabase(filename)
  cleanup.push(() => db.close())
  expect(readOnly).toBe(false)
  return db
}

function legacy(stateDirectory: string): Database.Database {
  const filename = journalDatabasePath(stateDirectory)
  const seed = new Database(filename)
  seed.exec(createJournalTablesSql() + createAgentSessionRecordTablesSql())
  seed.pragma('user_version=4')
  seed.close()
  const { db } = openJournalDatabase(filename)
  cleanup.push(() => db.close())
  db.pragma('wal_autocheckpoint=0')
  return db
}

function hash(filename: string): string {
  return createHash('sha256').update(readFileSync(filename)).digest('hex')
}

function sourceHashes(stateDirectory: string) {
  const filename = journalDatabasePath(stateDirectory)
  return [hash(filename), hash(`${filename}-wal`)]
}

function seedSource(db: Database.Database): void {
  db.exec(`INSERT INTO journal_sessions VALUES('chat','workspace','epoch');
    INSERT INTO journal_rows VALUES('chat','epoch',1,100,'wal-backed source row');
    INSERT INTO agent_session_records VALUES('chat','{"title":"original"}');
    INSERT INTO agent_session_tabs VALUES('tab','chat',1);
    INSERT INTO agent_session_operations VALUES('operation','{"owner":"original"}');
    INSERT INTO agent_session_retired_claim_keys VALUES('retired',10);
    INSERT INTO agent_session_attachment_claims VALUES('upload','chat',100);
    INSERT INTO agent_session_command_receipts VALUES('operation','chat','caller','send','fingerprint',
      'accepted','{"kind":"stop"}',NULL,100);
    INSERT INTO queued_messages(session_id,message_id,position,body_json,fingerprint,created_at,
      host_instance,state) VALUES('chat','queued',1,'{}','fingerprint',100,'host','waiting');
    INSERT INTO journal_outcome_generations VALUES(1,'chat','epoch');
    INSERT INTO journal_outcome_epochs VALUES('chat','epoch',1,3,1,0);
    INSERT INTO journal_outcomes VALUES(1,1,'field','entry',3,'1','source outcome',0)`)
}

it('publishes an empty incremental store that retains new authoritative state on reopen', async () => {
  const stateDirectory = directory()
  const filename = await initializeJournalDomainDatabase(stateDirectory)
  expect(filename).toBe(journalDomainDatabasePath(stateDirectory))
  const db = open(filename)
  db.exec(`INSERT INTO agent_session_records VALUES('new','{"title":"new chat"}');
    INSERT INTO journal_chat_state(workspace_id,session_id,epoch,last_sequence,highest_fence)
    VALUES('workspace','new','epoch',2,1)`)
  expect(db.pragma('auto_vacuum', { simple: true })).toBe(2)
  expect(db.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' })
  const reopened = open(await initializeJournalDomainDatabase(stateDirectory))
  expect(reopened.prepare('SELECT record_json FROM agent_session_records').get()).toEqual({
    record_json: '{"title":"new chat"}'
  })
  expect(reopened.prepare('SELECT last_sequence FROM journal_chat_state').get()).toEqual({
    last_sequence: 2
  })
})

// Windows needs a privilege to create a symlink.
it.runIf(process.platform !== 'win32')(
  'refuses a link whose database is missing instead of starting empty there, and opens it once restored',
  async () => {
    const stateDirectory = directory()
    const filename = await initializeJournalDomainDatabase(stateDirectory)
    const seeded = openJournalDomainDatabase(filename).db
    seeded.exec(`INSERT INTO agent_session_records VALUES('saved','{"title":"saved chat"}')`)
    seeded.close()
    const localDisk = directory()
    const target = join(localDisk, 'chats.db')
    const elsewhere = join(directory(), 'chats.db')
    renameSync(filename, elsewhere)
    symlinkSync(target, filename)

    await expect(initializeJournalDomainDatabase(stateDirectory)).rejects.toThrow(target)
    expect(() => openJournalDomainDatabase(filename)).toThrow(target)
    expect(readdirSync(localDisk)).toEqual([])

    renameSync(elsewhere, target)
    const restored = open(await initializeJournalDomainDatabase(stateDirectory))
    expect(restored.prepare('SELECT record_json FROM agent_session_records').get()).toEqual({
      record_json: '{"title":"saved chat"}'
    })
  }
)

function stagedNames(stateDirectory: string): string[] {
  return readdirSync(stateDirectory).filter((name) => name.startsWith('.journal-domain-staged-'))
}

it.runIf(process.platform !== 'win32')(
  'publishes from a source beside the destination, so a link backing file survives temp cleanup and the database reopens with its data',
  async () => {
    const stateDirectory = directory()
    fsFaults.prootLinks = true
    const filename = await initializeJournalDomainDatabase(stateDirectory)
    expect(fsFaults.linkSources.map((source) => dirname(source))).toEqual([stateDirectory])
    const seeded = openJournalDomainDatabase(filename).db
    seeded.exec(`INSERT INTO agent_session_records VALUES('saved','{"title":"saved chat"}')`)
    seeded.close()

    const reopened = open(await initializeJournalDomainDatabase(stateDirectory))
    expect(reopened.prepare('SELECT record_json FROM agent_session_records').get()).toEqual({
      record_json: '{"title":"saved chat"}'
    })
  }
)

it.runIf(process.platform !== 'win32')(
  'recovers a dangling link left by an interrupted start whose temporary folder is gone',
  async () => {
    const stateDirectory = directory()
    const filename = journalDomainDatabasePath(stateDirectory)
    symlinkSync(
      join(stateDirectory, '.journal-domain-import-999999-stale1', '.l2s.snapshot.db0001'),
      filename
    )

    const db = open(await initializeJournalDomainDatabase(stateDirectory))
    expect(lstatSync(filename).isSymbolicLink()).toBe(false)
    expect(db.prepare('SELECT COUNT(*) AS saved FROM agent_session_records').get()).toEqual({
      saved: 0
    })
  }
)

it.runIf(process.platform !== 'win32')(
  'refuses every other dangling link and leaves it untouched',
  async () => {
    const stateDirectory = directory()
    const filename = journalDomainDatabasePath(stateDirectory)
    const missingOwnFolder = join(stateDirectory, 'elsewhere', 'snapshot.db')
    symlinkSync(missingOwnFolder, filename)
    await expect(initializeJournalDomainDatabase(stateDirectory)).rejects.toThrow(missingOwnFolder)
    expect(readlinkSync(filename)).toBe(missingOwnFolder)

    const otherDisk = directory()
    const initializerOutside = join(
      otherDisk,
      '.journal-domain-import-999999-stale1',
      'snapshot.db'
    )
    rmSync(filename)
    symlinkSync(initializerOutside, filename)
    await expect(initializeJournalDomainDatabase(stateDirectory)).rejects.toThrow(
      initializerOutside
    )
    expect(readlinkSync(filename)).toBe(initializerOutside)
    expect(readdirSync(otherDisk)).toEqual([])

    // The folder exists (this process's own, so it is never abandoned): the target is only missing, keep the link.
    const liveFolder = join(stateDirectory, `.journal-domain-import-${process.pid}-stale1`)
    mkdirSync(liveFolder)
    const missingTarget = join(liveFolder, '.l2s.snapshot.db0001')
    rmSync(filename)
    symlinkSync(missingTarget, filename)
    await expect(initializeJournalDomainDatabase(stateDirectory)).rejects.toThrow(missingTarget)
    expect(readlinkSync(filename)).toBe(missingTarget)
  }
)

it.runIf(process.platform !== 'win32')(
  'recovers a stuck link when the state directory is reached through a symlink',
  async () => {
    const realState = directory()
    const stateDirectory = join(directory(), 'state')
    symlinkSync(realState, stateDirectory)
    // proot writes the canonical path into the link, not the path the caller used.
    symlinkSync(
      join(realState, '.journal-domain-import-999999-stale1', '.l2s.snapshot.db0001'),
      journalDomainDatabasePath(stateDirectory)
    )

    const db = open(await initializeJournalDomainDatabase(stateDirectory))
    expect(lstatSync(journalDomainDatabasePath(realState)).isSymbolicLink()).toBe(false)
    expect(db.prepare('SELECT COUNT(*) AS saved FROM agent_session_records').get()).toEqual({
      saved: 0
    })
  }
)

it('removes the staged name after a successful link, a lost race and a failed link', async () => {
  const published = directory()
  await initializeJournalDomainDatabase(published)
  expect(stagedNames(published)).toEqual([])

  const lostRace = directory()
  fsFaults.linkError = 'EEXIST'
  await expect(initializeJournalDomainDatabase(lostRace)).resolves.toBe(
    journalDomainDatabasePath(lostRace)
  )
  expect(stagedNames(lostRace)).toEqual([])

  const failed = directory()
  fsFaults.linkError = 'EIO'
  await expect(initializeJournalDomainDatabase(failed)).rejects.toThrow('injected')
  fsFaults.linkError = ''
  expect(stagedNames(failed)).toEqual([])
  expect(readdirSync(failed).filter((name) => name.startsWith('.journal-domain-import-'))).toEqual(
    []
  )
  open(await initializeJournalDomainDatabase(failed))
})

it.runIf(process.platform !== 'win32')(
  'unlinks only the name of a staged database left by a dead process, never its contents',
  async () => {
    const stateDirectory = directory()
    const filename = await initializeJournalDomainDatabase(stateDirectory)
    const seeded = openJournalDomainDatabase(filename).db
    seeded.exec(`INSERT INTO agent_session_records VALUES('saved','{"title":"saved chat"}')`)
    seeded.close()
    linkSync(
      filename,
      join(stateDirectory, '.journal-domain-staged-999999-00000000-0000-4000-8000-000000000000.db')
    )

    await initializeJournalDomainDatabase(stateDirectory)
    expect(stagedNames(stateDirectory)).toEqual([])
    const reopened = open(filename)
    expect(reopened.prepare('SELECT record_json FROM agent_session_records').get()).toEqual({
      record_json: '{"title":"saved chat"}'
    })
  }
)

it('keeps a native hard link as the published database, with the staged name removed', async () => {
  const stateDirectory = directory()
  const filename = await initializeJournalDomainDatabase(stateDirectory)
  expect(fsFaults.linkSources.map((source) => dirname(source))).toEqual([stateDirectory])
  expect(stagedNames(stateDirectory)).toEqual([])
  const seeded = openJournalDomainDatabase(filename).db
  seeded.exec(`INSERT INTO agent_session_records VALUES('saved','{"title":"saved chat"}')`)
  seeded.close()
  const reopened = open(await initializeJournalDomainDatabase(stateDirectory))
  expect(reopened.prepare('SELECT record_json FROM agent_session_records').get()).toEqual({
    record_json: '{"title":"saved chat"}'
  })
})

it('copies opaque profile metadata in source order from the committed WAL, without copying transcripts or changing the original', async () => {
  const stateDirectory = directory()
  const source = legacy(stateDirectory)
  seedSource(source)
  source.exec(`INSERT INTO agent_session_records VALUES('a','unreadable opaque record');
    INSERT INTO agent_session_store_meta VALUES('tabs_recorded','1');
    INSERT INTO agent_session_attachment_sweeps VALUES('owed-upload',123)`)
  const before = sourceHashes(stateDirectory)
  const current = open(await initializeJournalDomainDatabase(stateDirectory))
  expect(
    current.prepare('SELECT session_id,record_json FROM agent_session_records ORDER BY rowid').all()
  ).toEqual([
    { session_id: 'chat', record_json: '{"title":"original"}' },
    { session_id: 'a', record_json: 'unreadable opaque record' }
  ])
  expect(
    current.prepare('SELECT session_id,workspace_id,epoch FROM journal_chat_state').all()
  ).toEqual([{ session_id: 'chat', workspace_id: 'workspace', epoch: null }])
  expect(
    current.prepare('SELECT tab_id,session_id,position FROM agent_session_tabs').get()
  ).toEqual({ tab_id: 'tab', session_id: 'chat', position: 1 })
  expect(current.prepare('SELECT row_json FROM agent_session_operations').get()).toEqual({
    row_json: '{"owner":"original"}'
  })
  expect(current.prepare('SELECT * FROM agent_session_retired_claim_keys').get()).toEqual({
    key_id: 'retired',
    retired_at: 10
  })
  expect(current.prepare('SELECT * FROM agent_session_store_meta').get()).toEqual({
    key: 'tabs_recorded',
    value: '1'
  })
  expect(current.prepare('SELECT result_json FROM agent_session_command_receipts').get()).toEqual({
    result_json: '{"kind":"stop"}'
  })
  expect(current.prepare('SELECT * FROM agent_session_attachment_claims').get()).toEqual({
    upload_id: 'upload',
    session_id: 'chat',
    claimed_at: 100
  })
  expect(current.prepare('SELECT * FROM agent_session_attachment_sweeps').get()).toEqual({
    upload_id: 'owed-upload',
    started_at: 123
  })
  expect(current.prepare('SELECT item_id FROM journal_items').all()).toEqual([])
  expect(source.prepare('SELECT row_json FROM journal_rows').get()).toEqual({
    row_json: 'wal-backed source row'
  })
  expect(sourceHashes(stateDirectory)).toEqual(before)
})

it('copies the original rows as saved when a receipt outlived its chat record', async () => {
  const stateDirectory = directory()
  const source = legacy(stateDirectory)
  seedSource(source)
  source.pragma('foreign_keys=OFF')
  source.exec(`INSERT INTO agent_session_command_receipts VALUES('orphan','deleted-chat','caller',
    'send','fingerprint','accepted','{"kind":"stop"}',NULL,100)`)
  const current = open(await initializeJournalDomainDatabase(stateDirectory))
  expect(
    current.prepare('SELECT operation_id FROM agent_session_command_receipts ORDER BY rowid').all()
  ).toEqual([{ operation_id: 'operation' }, { operation_id: 'orphan' }])
  expect(current.prepare('SELECT session_id FROM agent_session_records').all()).toEqual([
    { session_id: 'chat' }
  ])
})

it('never reimports metadata or consults a broken original once the new file is published', async () => {
  const stateDirectory = directory()
  const source = legacy(stateDirectory)
  seedSource(source)
  const filename = await initializeJournalDomainDatabase(stateDirectory)
  const current = open(filename)
  source.exec(`UPDATE agent_session_records SET record_json='later old-build metadata'`)
  current.exec(`UPDATE agent_session_records SET record_json='new authoritative metadata'`)
  expect(await initializeJournalDomainDatabase(stateDirectory)).toBe(filename)
  expect(current.prepare('SELECT record_json FROM agent_session_records').get()).toEqual({
    record_json: 'new authoritative metadata'
  })
  const isolated = directory()
  const published = await initializeJournalDomainDatabase(isolated)
  writeFileSync(journalDatabasePath(isolated), 'unreadable old database')
  const before = hash(published)
  expect(await initializeJournalDomainDatabase(isolated)).toBe(published)
  expect(hash(published)).toBe(before)
})

it('publishes complete metadata under competing initialization without replacing the winner or foreign files', async () => {
  const stateDirectory = directory()
  seedSource(legacy(stateDirectory))
  const foreign = join(stateDirectory, '.journal-domain-import-other-process')
  mkdirSync(foreign)
  writeFileSync(join(foreign, 'snapshot.db'), 'foreign evidence')
  const [first, second] = await Promise.all([
    initializeJournalDomainDatabase(stateDirectory),
    initializeJournalDomainDatabase(stateDirectory)
  ])
  expect(first).toBe(second)
  const winner = open(first)
  expect(winner.prepare('SELECT result_json FROM agent_session_command_receipts').get()).toEqual({
    result_json: '{"kind":"stop"}'
  })
  winner.exec(
    `INSERT INTO journal_chat_state(workspace_id,session_id,epoch,last_sequence,highest_fence) VALUES('workspace','winner','epoch',7,1)`
  )
  expect(
    open(await initializeJournalDomainDatabase(stateDirectory))
      .prepare('SELECT session_id,last_sequence FROM journal_chat_state WHERE epoch IS NOT NULL')
      .get()
  ).toEqual({ session_id: 'winner', last_sequence: 7 })
  expect(readFileSync(join(foreign, 'snapshot.db'), 'utf8')).toBe('foreign evidence')
})

it('discards an unpublished partial metadata import on failure and retries from the intact original', async () => {
  const stateDirectory = directory()
  const source = legacy(stateDirectory)
  seedSource(source)
  source.exec(
    'ALTER TABLE agent_session_command_receipts RENAME COLUMN accepted_at TO invalid_column'
  )
  const before = sourceHashes(stateDirectory)
  await expect(initializeJournalDomainDatabase(stateDirectory)).rejects.toThrow(/accepted_at/)
  expect(existsSync(journalDomainDatabasePath(stateDirectory))).toBe(false)
  expect(
    readdirSync(stateDirectory).filter((entry) => entry.startsWith('.journal-domain-import-'))
  ).toEqual([])
  expect(sourceHashes(stateDirectory)).toEqual(before)
  source.exec(
    'ALTER TABLE agent_session_command_receipts RENAME COLUMN invalid_column TO accepted_at'
  )
  const current = open(await initializeJournalDomainDatabase(stateDirectory))
  expect(current.prepare('SELECT result_json FROM agent_session_command_receipts').get()).toEqual({
    result_json: '{"kind":"stop"}'
  })
})

it.each([1, 100])(
  'refuses source schema %s without publishing an empty successful profile',
  async (version) => {
    const stateDirectory = directory()
    const filename = journalDatabasePath(stateDirectory)
    const source = new Database(filename)
    source.pragma(`user_version=${version}`)
    source.close()
    const before = hash(filename)
    await expect(initializeJournalDomainDatabase(stateDirectory)).rejects.toThrow()
    expect(existsSync(journalDomainDatabasePath(stateDirectory))).toBe(false)
    expect(hash(filename)).toBe(before)
  }
)

it('upgrades a minimal populated version-3 source read-only and converts its transcript', async () => {
  const root = directory()
  const sourceFilename = journalDatabasePath(root)
  const seed = new Database(sourceFilename)
  seed.exec(createJournalTablesSql())
  seed.pragma('user_version=3')
  runJournalTransaction(seed, () => {
    publishJournalSessionEpoch(seed, { sessionId: 'chat', workspaceId: 'workspace' }, 'epoch')
    for (const row of journalSqlRetryRows(false)) {
      insertJournalRow(seed, 'chat', row)
    }
  })
  seed.close()
  const before = hash(sourceFilename)
  const destination = open(await initializeJournalDomainDatabase(root))
  expect(
    destination.prepare('SELECT session_id,workspace_id,epoch FROM journal_chat_state').all()
  ).toEqual([{ session_id: 'chat', workspace_id: 'workspace', epoch: null }])
  expect(destination.prepare('SELECT session_id FROM agent_session_records').all()).toEqual([])
  const legacySource = openJournalLegacySource(sourceFilename)
  cleanup.push(() => legacySource.close())
  const prepared = prepareJournalDomainImport(legacySource, 'chat')
  expect(prepared).not.toBeNull()
  const { pages, ...header } = prepared!
  runJournalTransaction(destination, () => {
    for (const page of pages) {
      applyJournalSqlMaintenance(destination, { kind: 'import-page', target: header, page })
    }
    applyJournalSqlMaintenance(destination, { kind: 'import-finish', header })
  })
  expect(
    destination.prepare('SELECT item_id,kind,revision FROM journal_items ORDER BY ordinal').all()
  ).toEqual([
    { item_id: 'orca:command-turn%3Acompact', kind: 'turn', revision: 2 },
    { item_id: 'orca:first', kind: 'message', revision: 0 },
    { item_id: 'orca:retry', kind: 'message', revision: 0 },
    { item_id: 'orca:send', kind: 'message', revision: 1 }
  ])
  expect(hash(sourceFilename)).toBe(before)
})

it('refuses a version-4 source missing required agent_session_records without publishing', async () => {
  const root = directory()
  const source = legacy(root)
  source.exec('DROP TABLE agent_session_records')
  await expect(initializeJournalDomainDatabase(root)).rejects.toThrow(
    /no such table: agent_session_records/
  )
  expect(existsSync(journalDomainDatabasePath(root))).toBe(false)
})

it('opens a newer store read-only before changing persistent pragmas or its only version ledger', () => {
  const filename = join(directory(), 'newer.db')
  const seed = new Database(filename)
  seed.exec(
    `CREATE TABLE future_records(value TEXT); INSERT INTO future_records VALUES('authoritative future data'); PRAGMA user_version=100`
  )
  seed.close()
  const before = hash(filename)
  const { db, readOnly } = openJournalDomainDatabase(filename)
  cleanup.push(() => db.close())
  expect(readOnly).toBe(true)
  expect(db.prepare('SELECT value FROM future_records').get()).toEqual({
    value: 'authoritative future data'
  })
  expect(() => db.exec("INSERT INTO future_records VALUES('forbidden')")).toThrow(/readonly/i)
  expect(() => migrateJournalDomainSchema(db)).toThrow(
    'journal domain schema is newer than this writer'
  )
  expect(hash(filename)).toBe(before)
})

it('preserves positive person and historical system deletion evidence from imported profiles', async () => {
  const stateDirectory = directory()
  const source = legacy(stateDirectory)
  seedSource(source)
  for (const [operation, caller] of [
    ['person-card', 'trusted-local:desktop'],
    ['system-card', 'trusted-local:orchestration:session:chat']
  ]) {
    const fingerprint = structuredAgentSessionPayloadFingerprint({
      method: 'agentSession.queuedMessageDelete',
      sessionId: 'chat',
      fields: { messageId: operation }
    })
    source
      .prepare(`INSERT INTO agent_session_command_receipts VALUES(?, 'chat', ?,
      'agentSession.queuedMessageDelete', ?, 'accepted', ?, NULL, 100)`)
      .run(
        `delete-${operation}`,
        caller,
        fingerprint,
        JSON.stringify({ kind: 'queued-draft', messageId: operation })
      )
  }
  const current = open(await initializeJournalDomainDatabase(stateDirectory))
  const attempt = { mailbox_handle: 'run:original', message_id: 'mail', session_id: 'chat' }
  expect(readMailWithdrawal(current, { ...attempt, operation_id: 'person-card' }, 'epoch')).toBe(
    'person'
  )
  expect(readMailWithdrawal(current, { ...attempt, operation_id: 'system-card' }, 'epoch')).toBe(
    'system'
  )
  expect(
    readMailWithdrawal(current, { ...attempt, operation_id: 'unattributed-card' }, 'epoch')
  ).toBe('unknown')
})

it('upgrades schema one atomically without trusting old forms or changing source bodies', () => {
  const db = new Database(':memory:')
  cleanup.push(() => db.close())
  db.exec(JOURNAL_DOMAIN_SCHEMA_001.replace('  wire_version INTEGER,\n', ''))
  db.pragma('user_version=1')
  db.exec(`INSERT INTO journal_items(session_id,epoch,item_id,ordinal,revision,sequence,sequence_index,owner_fence,payload_json,placement_json)
    VALUES('chat','epoch','item',0,1,1,0,1,'authoritative source','{}')`)
  const pragma = db.pragma.bind(db)
  const publication = vi.spyOn(db, 'pragma').mockImplementation((sql, ...args) => {
    if (sql === 'user_version = 2') {
      throw new Error('version publication failed')
    }
    return pragma(sql, ...args)
  })
  expect(() => migrateJournalDomainSchema(db)).toThrow('version publication failed')
  publication.mockRestore()
  expect(db.pragma('user_version', { simple: true })).toBe(1)
  expect(() => db.prepare('SELECT wire_version FROM journal_items')).toThrow(/no such column/)
  migrateJournalDomainSchema(db)
  expect(db.pragma('user_version', { simple: true })).toBe(2)
  expect(db.prepare('SELECT payload_json,wire_version FROM journal_items').get()).toEqual({
    payload_json: 'authoritative source',
    wire_version: null
  })
  migrateJournalDomainSchema(db)
  expect(db.prepare('SELECT payload_json,wire_version FROM journal_items').get()).toEqual({
    payload_json: 'authoritative source',
    wire_version: null
  })
})
