import { checkQueuedEditCapacity } from '../journal-sql-queue-edit-capacity'
import { QUEUED_MESSAGES_PUBLISHED_MAX_BYTES } from '../queued-messages/queued-message-published-bytes'
import { protectAudioJournal } from './journal-domain-migrations'
import { assertJournalChatReadable } from '../replay/journal-open-failure'
import { JOURNAL_LEGACY_SOURCE_RECEIPT } from './journal-legacy-source-receipt'
import { captureJournalLegacySourceReceipt } from './journal-legacy-source-capture'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
import { journalSqlRetryRows } from '../journal-sql-retry-rows.test-fixture'
import { prepareJournalDomainImport } from '../journal-domain-import'
import { applyJournalSqlMaintenance } from '../journal-sql-maintenance'
import {
  initializeJournalDomainDatabase,
  openJournalDomainDatabase
} from './journal-domain-database'
import { readMailWithdrawal } from '../writing/mail-withdrawal-receipts'
import { structuredAgentSessionPayloadFingerprint } from '../../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { agentJournalSubmissionKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { migrateJournalDomainSchema } from '../journal-domain-schema'
import { JOURNAL_DOMAIN_SCHEMA_001 } from './journal-domain-schema-001'
import { readJournalDomainOutline, saveJournalDomainOutlineCache } from '../journal-domain-outline'
import { readJournalDomainEarliestAcceptedOperationSequence } from '../journal-domain-send-and-prompt-reads'
import { sqlJournalStatusItems } from '../journal-sql-status-items'
import { JournalSqlScope } from '../journal-sql-scope'
import { JournalSqlStatusContext } from '../journal-sql-status-context'
import {
  readJournalSqlTurnUsageLimit,
  readJournalSqlTurnUsageLimitBetween
} from '../journal-sql-usage-limit-lookup'
import { JOURNAL_USAGE_LIMIT_STATUS_FAILURE_SQL } from './journal-submission-window-indexes'
import { hasJournalLookupIndex, hasJournalTableIndex } from '../journal-sql-index-presence'

const cleanup: (() => void)[] = []
afterEach(() => {
  vi.restoreAllMocks()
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

it('rebuilds an outline stamped by the restart-folding projection', () => {
  const db = open(join(directory(), 'outline.db'))
  db.exec(`
    INSERT INTO journal_chat_state(session_id, workspace_id, epoch, last_sequence, highest_fence)
      VALUES('s1', 'w1', 'ep1', 0, 1);
  `)
  const scope = new JournalSqlScope(db, 's1', 'ep1')
  const budget = 64 * 1024
  const initial = readJournalDomainOutline(scope, budget)
  expect(
    saveJournalDomainOutlineCache(db, {
      ...initial.cache!,
      json: JSON.stringify({ ...initial.outline, cacheVersion: 2 })
    })
  ).toBe(true)

  const rebuilt = readJournalDomainOutline(scope, budget)
  expect(rebuilt).toEqual(initial)
  expect(saveJournalDomainOutlineCache(db, rebuilt.cache!)).toBe(true)
  expect(readJournalDomainOutline(scope, budget)).toEqual({ outline: initial.outline })
})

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

it('copies tables whose rowid is an INTEGER PRIMARY KEY alongside tables without one', async () => {
  const stateDirectory = directory()
  const source = legacy(stateDirectory)
  source.exec(`INSERT INTO pr_check_events VALUES(7,'host/owner/repo#1','sha',1,'passed',100,200,1);
    INSERT INTO pr_check_contexts VALUES('host/owner/repo#1','sha','build','success','run',0)`)
  const current = open(await initializeJournalDomainDatabase(stateDirectory))
  expect(current.prepare('SELECT rowid AS rowid,* FROM pr_check_events').all()).toEqual([
    {
      rowid: 7,
      id: 7,
      pr_key: 'host/owner/repo#1',
      head_sha: 'sha',
      occurrence: 1,
      verdict: 'passed',
      completed_at: 100,
      observed_at: 200,
      is_current_head: 1
    }
  ])
  expect(current.prepare('SELECT * FROM pr_check_contexts').all()).toEqual([
    {
      pr_key: 'host/owner/repo#1',
      head_sha: 'sha',
      context: 'build',
      last_state: 'success',
      last_run_id: 'run',
      pending_seen: 0
    }
  ])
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

it('protects room for a returned recording when replacing a queue card', () => {
  const db = open(join(directory(), 'edit.db'))
  const target = { sessionId: 'chat', epoch: 'ep' }
  const body = (text: string) => ({
    kind: 'message' as const,
    role: 'user' as const,
    blocks: [{ type: 'text' as const, text }]
  })
  db.prepare(`INSERT INTO journal_submission_attempts
    (session_id,epoch,message_id,attempt_sequence,attempt_index,current,item_id,ordinal,
     submitted_at,fingerprint,dispatch_state,admission_body_json,payload_json)
    VALUES ('chat','ep','mic',1,0,1,'item',1,1,'fp','pending',?,'{}')`).run(
    JSON.stringify({
      ...body(''),
      blocks: [{ type: 'audio', dataUrl: 'data:audio/wav;base64,AAAA' }]
    })
  )
  const insert = db.prepare(`INSERT INTO journal_queue_cards
    (session_id,epoch,message_id,revision,state,position,payload_json)
    VALUES ('chat','ep',?,1,'waiting',?,?)`)
  insert.run('edit', 1, JSON.stringify({ body: body('old') }))
  const room = QUEUED_MESSAGES_PUBLISHED_MAX_BYTES - 256 - JSON.stringify(body('')).length * 2
  insert.run('other', 2, JSON.stringify({ body: body('x'.repeat(room)) }))
  const edit = (size: number) => checkQueuedEditCapacity(db, target, 'edit', body('x'.repeat(size)))
  expect(() => edit(128)).not.toThrow()
  expect(() => edit(256)).toThrow('agent_session_operation_invalid')
  db.exec("UPDATE journal_submission_attempts SET dispatch_state='accepted'")
  expect(() => edit(256)).not.toThrow()
})

it('publishes the audio reader requirement atomically and keeps it across reopen', () => {
  const filename = join(directory(), 'audio.db')
  const { db } = openJournalDomainDatabase(filename)
  const version = () => Number(db.pragma('user_version', { simple: true }))
  const previousReader = 2
  expect(version()).toBe(previousReader)
  db.exec('BEGIN')
  protectAudioJournal(db)
  db.exec('ROLLBACK')
  expect(version()).toBe(previousReader)
  runJournalTransaction(db, () => protectAudioJournal(db))
  expect(version()).toBe(3)
  expect(() => assertJournalChatReadable(version() > previousReader)).toThrow()
  db.close()
  const reopened = openJournalDomainDatabase(filename)
  cleanup.push(() => reopened.db.close())
  expect(reopened.readOnly).toBe(false)
  expect(reopened.db.pragma('user_version', { simple: true })).toBe(3)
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

it('records the original as last absorbed without copying its later profile metadata', async () => {
  const root = directory()
  const filename = journalDatabasePath(root)
  const source = new Database(filename)
  source.exec(createJournalTablesSql() + createAgentSessionRecordTablesSql())
  source.pragma('user_version=4')
  source
    .prepare('INSERT INTO agent_session_store_meta VALUES (?, ?)')
    .run(JOURNAL_LEGACY_SOURCE_RECEIPT, 'untrusted legacy value')
  source.close()
  const original = captureJournalLegacySourceReceipt(filename)
  expect(original.disposition).toBe('copied-source')
  const destination = open(await initializeJournalDomainDatabase(root))
  const receipt = () =>
    destination
      .prepare('SELECT value FROM agent_session_store_meta WHERE key=?')
      .get(JOURNAL_LEGACY_SOURCE_RECEIPT)?.value
  expect(JSON.parse(String(receipt()))).toEqual(original)
  const old = new Database(filename)
  old
    .prepare('INSERT INTO agent_session_store_meta VALUES (?, ?)')
    .run('old-build-append', 'history still owed')
  old.close()
  expect(captureJournalLegacySourceReceipt(filename)).not.toEqual(original)
  await initializeJournalDomainDatabase(root)
  // The receipt names the original as last absorbed; old-build profile metadata stays there.
  expect(JSON.parse(String(receipt()))).toEqual(captureJournalLegacySourceReceipt(filename))
  expect(
    destination
      .prepare("SELECT value FROM agent_session_store_meta WHERE key='old-build-append'")
      .get()
  ).toBeUndefined()
  const reopened = new Database(filename, { readonly: true })
  expect(
    reopened
      .prepare("SELECT value FROM agent_session_store_meta WHERE key='old-build-append'")
      .get()
  ).toEqual({ value: 'history still owed' })
  reopened.close()
})

it('skips full-table journal_items index builds on populated upgrades and serves reads via baseline indexes', () => {
  const deferredItemIndexes = [
    'journal_items_outline_source',
    'journal_items_opener_sequence',
    'journal_items_root_turn_position',
    'journal_items_usage_limit_status',
    'journal_items_prediction_denied_status',
    'journal_items_producer_ordinal'
  ]
  const deferredTableIndexes = [
    ['journal_submission_attempts', 'journal_submission_queued_card_settled'],
    ['journal_queue_cards', 'journal_queue_consumed_as']
  ] as const
  const indexNames = (db: Database.Database): string[] =>
    db
      .prepare("SELECT name FROM sqlite_master WHERE type='index'")
      .all()
      .map((row) => String(row.name))

  // A brand-new empty DB creates all additive indexes immediately.
  const freshFile = join(directory(), 'fresh.db')
  const fresh = open(freshFile)
  for (const name of deferredItemIndexes) {
    expect(indexNames(fresh)).toContain(name)
  }
  for (const [, name] of deferredTableIndexes) {
    expect(indexNames(fresh)).toContain(name)
  }

  // Simulate an existing v1.4.274 DB with populated tables and without post-v1.4.274 additive indexes.
  const upgradedFile = join(directory(), 'upgraded.db')
  const seeded = new Database(upgradedFile)
  seeded.exec(JOURNAL_DOMAIN_SCHEMA_001)
  seeded.pragma('user_version = 2')
  seeded.exec(`
    INSERT INTO journal_chat_state(session_id, workspace_id, epoch, last_sequence, retained_sequence, highest_fence)
      VALUES('s1', 'w1', 'ep1', 2, 0, 1);
    INSERT INTO journal_items(
      session_id, epoch, item_id, ordinal, revision, sequence, sequence_index, owner_fence,
      hidden, root, kind, message_role, turn_id, turn_item_id, opener_item_id,
      payload_json, outline_source_json, placement_json
    ) VALUES (
      's1', 'ep1', 'turn-1', 1, 1, 1, 0, 1,
      0, 1, 'turn', NULL, 't1', 'turn-1', '${agentJournalSubmissionKey('op-1')}',
      '{"itemId":"turn-1","sequence":1,"body":{"kind":"turn","turnId":"t1","state":"completed"}}',
      NULL, '{}'
    );
    INSERT INTO journal_submission_attempts(
      session_id, epoch, message_id, attempt_sequence, attempt_index, current, item_id, ordinal,
      submitted_at, fingerprint, dispatch_state, dispatch_fence, payload_json, outline_json
    ) VALUES (
      's1', 'ep1', 'op-1', 1, 0, 1, 'msg-1', 1,
      1000, 'fp-1', 'accepted', 1, '{"messageId":"op-1","itemId":"msg-1","queuedMessageId":"card-1"}', '{"messageId":"op-1"}'
    );
    INSERT INTO journal_queue_cards(
      session_id, epoch, message_id, revision, state, position, command_turn_item_id, payload_json
    ) VALUES (
      's1', 'ep1', 'card-1', 1, 'consumed', 1, NULL, '{"consumedAs":"op-1"}'
    );
  `)
  seeded.close()

  const upgraded = open(upgradedFile)
  for (const name of deferredItemIndexes) {
    expect(indexNames(upgraded)).not.toContain(name)
  }
  for (const [, name] of deferredTableIndexes) {
    expect(indexNames(upgraded)).not.toContain(name)
  }

  // All query paths succeed without requiring the deferred indexes.
  const scope = new JournalSqlScope(upgraded, 's1', 'ep1')
  expect(readJournalDomainOutline(scope, 64 * 1024).outline.sessionId).toBe('s1')
  expect(readJournalDomainEarliestAcceptedOperationSequence(scope, ['op-1'], 2, 'ep1')).toBe(1)
  expect(readJournalDomainEarliestAcceptedOperationSequence(scope, ['card-1'], 2, 'ep1')).toBe(1)
  const statusContext = new JournalSqlStatusContext(scope)
  const rootTurns = [
    ...sqlJournalStatusItems(scope, (itemId) => statusContext.item(itemId), {
      kind: 'turns',
      root: true
    })
  ]
  expect(rootTurns.map((entry) => entry.item.itemId)).toEqual(['turn-1'])
  expect(readJournalSqlTurnUsageLimit(statusContext, 'turn-1')).toBeNull()
  expect(
    readJournalSqlTurnUsageLimitBetween(
      statusContext,
      'turn-1',
      { sequence: 0, sequenceIndex: 0, ordinal: 0 },
      { sequence: 3, sequenceIndex: 0, ordinal: 3 }
    )
  ).toBeNull()

  // Usage-limit fallback must use turn-scoped journal_items_stop_turn, never journal_items_kind.
  const usagePlan = upgraded
    .prepare(
      `EXPLAIN QUERY PLAN SELECT item_id FROM journal_items INDEXED BY journal_items_stop_turn
       WHERE session_id=? AND epoch=? AND hidden=0 AND root=1 AND kind='status' AND turn_item_id=? AND turn_item_id IS NOT NULL
       AND ${JOURNAL_USAGE_LIMIT_STATUS_FAILURE_SQL}
       ORDER BY sequence ASC,sequence_index ASC,ordinal ASC LIMIT 1`
    )
    .all('s1', 'ep1', 'turn-1')
    .map((row) => String(row.detail))
    .join(' | ')
  expect(usagePlan).toContain(
    'journal_items_stop_turn (session_id=? AND epoch=? AND turn_item_id=?)'
  )
  expect(usagePlan).not.toContain('journal_items_kind')

  // Outline fallback must use v1.4.286 journal_items_visible_position with zero temp B-tree sort.
  const outlinePlan = upgraded
    .prepare(
      `EXPLAIN QUERY PLAN SELECT outline_source_json FROM journal_items
       INDEXED BY journal_items_visible_position WHERE session_id=? AND epoch=? AND hidden=0
       AND outline_source_json IS NOT NULL ORDER BY sequence,sequence_index,ordinal`
    )
    .all('s1', 'ep1')
    .map((row) => String(row.detail))
    .join(' | ')
  expect(outlinePlan).toContain('journal_items_visible_position (session_id=? AND epoch=?)')
  expect(outlinePlan).not.toContain('TEMP B-TREE FOR ORDER BY')
  expect(outlinePlan).not.toContain('journal_items_send_place')

  for (const name of deferredItemIndexes) {
    expect(hasJournalLookupIndex(upgraded, name)).toBe(false)
    expect(hasJournalLookupIndex(fresh, name)).toBe(true)
  }
  for (const [table, name] of deferredTableIndexes) {
    expect(hasJournalTableIndex(upgraded, table, name)).toBe(false)
    expect(hasJournalTableIndex(fresh, table, name)).toBe(true)
  }
})

it('matches v1.4.286 fallback results and index plans for usage-limit and outline reads', () => {
  const populate = (db: Database.Database): void => {
    const usageStatusPayload = JSON.stringify({
      itemId: 'status-ul',
      sequence: 2,
      body: {
        kind: 'status',
        failure: { kind: 'usageLimitReached', message: 'limit reached', resetAt: 1_700_000_000_000 }
      }
    })
    const outlineSource = JSON.stringify({
      item: {
        itemId: 'msg-1',
        sequence: 1,
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'hello' }] }
      },
      message: { id: 'msg-1', role: 'user', blocks: [{ type: 'text', text: 'hello' }] },
      preview: { text: 'hello', imageCount: 0 }
    })
    db.exec(`
      INSERT INTO journal_chat_state(session_id, workspace_id, epoch, last_sequence, retained_sequence, highest_fence)
        VALUES('s1', 'w1', 'ep1', 3, 0, 1);
      INSERT INTO journal_items(
        session_id, epoch, item_id, ordinal, revision, sequence, sequence_index, owner_fence,
        hidden, root, kind, message_role, turn_id, turn_item_id, opener_item_id,
        payload_json, outline_source_json, placement_json
      ) VALUES
        ('s1', 'ep1', 'msg-1', 1, 1, 1, 0, 1, 0, 1, 'message', 'user', 't1', 'turn-1', NULL,
          '{"itemId":"msg-1","sequence":1,"body":{"kind":"message","role":"user","blocks":[{"type":"text","text":"hello"}]}}',
          '${outlineSource}', '{}'),
        ('s1', 'ep1', 'status-ul', 2, 1, 2, 0, 1, 0, 1, 'status', NULL, 't1', 'turn-1', NULL,
          '${usageStatusPayload}', NULL, '{}'),
        ('s1', 'ep1', 'status-other', 3, 1, 3, 0, 1, 0, 1, 'status', NULL, 't2', 'turn-2', NULL,
          '{"itemId":"status-other","sequence":3,"body":{"kind":"status","failure":{"kind":"other"}}}',
          NULL, '{}');
    `)
  }

  // Fresh DB has the new additive indexes.
  const freshDb = open(join(directory(), 'parity-fresh.db'))
  populate(freshDb)

  // Upgraded v1.4.286 DB lacks the 4 post-v1.4.286 indexes.
  const upgradedPath = join(directory(), 'parity-upgraded.db')
  const seeded = new Database(upgradedPath)
  seeded.exec(JOURNAL_DOMAIN_SCHEMA_001)
  seeded.pragma('user_version = 2')
  populate(seeded)
  seeded.close()
  const upgradedDb = open(upgradedPath)

  // Spy on real SQL executed by the fallback paths on upgradedDb.
  const prepareSpy = vi.spyOn(upgradedDb, 'prepare')

  const freshScope = new JournalSqlScope(freshDb, 's1', 'ep1')
  const upgradedScope = new JournalSqlScope(upgradedDb, 's1', 'ep1')
  const freshStatus = new JournalSqlStatusContext(freshScope)
  const upgradedStatus = new JournalSqlStatusContext(upgradedScope)

  // 1. Usage-limit lookups return identical results and execute INDEXED BY journal_items_stop_turn.
  expect(readJournalSqlTurnUsageLimit(upgradedStatus, 'turn-1')).toEqual(
    readJournalSqlTurnUsageLimit(freshStatus, 'turn-1')
  )
  expect(readJournalSqlTurnUsageLimit(upgradedStatus, 'turn-1')).not.toBeNull()
  expect(
    readJournalSqlTurnUsageLimitBetween(
      upgradedStatus,
      'turn-1',
      { sequence: 1, sequenceIndex: 0, ordinal: 1 },
      { sequence: 3, sequenceIndex: 0, ordinal: 3 }
    )
  ).toEqual(
    readJournalSqlTurnUsageLimitBetween(
      freshStatus,
      'turn-1',
      { sequence: 1, sequenceIndex: 0, ordinal: 1 },
      { sequence: 3, sequenceIndex: 0, ordinal: 3 }
    )
  )
  const seenSql = (): string[] => prepareSpy.mock.calls.map(([sql]) => sql)
  const usageSqls = seenSql().filter((sql) => sql.includes('usageLimitReached'))
  expect(usageSqls.length).toBeGreaterThanOrEqual(2)
  for (const sql of usageSqls) {
    expect(sql).toContain('INDEXED BY journal_items_stop_turn')
    expect(sql).not.toContain('journal_items_kind')
  }

  // 2. Outline fallback returns identical populated results and executes INDEXED BY journal_items_visible_position.
  const upgradedOutline = readJournalDomainOutline(upgradedScope, 64 * 1024)
  const freshOutline = readJournalDomainOutline(freshScope, 64 * 1024)
  expect(upgradedOutline).toEqual(freshOutline)
  expect(upgradedOutline.outline.entries).toHaveLength(1)
  expect(upgradedOutline.outline.entries[0]).toMatchObject({
    itemId: 'msg-1',
    preview: 'hello',
    imageCount: 0
  })
  const outlineSql = seenSql().find((sql) => sql.includes('SELECT outline_source_json'))
  expect(outlineSql).toContain('INDEXED BY journal_items_visible_position')
  expect(outlineSql).not.toContain('journal_items_send_place')
  prepareSpy.mockRestore()
})
