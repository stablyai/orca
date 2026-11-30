// @orca-isolated-worker: starting the headless lifecycle can set shutdown state for the process.
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { journalDomainDatabasePath } from '../../native-chat/agent-session-journal/database/journal-database-paths'
import { openJournalDomainDatabase } from '../../native-chat/agent-session-journal/database/journal-domain-database'
import { readJournalRunChatWriterFloor } from '../../native-chat/agent-session-journal/database/journal-run-chat-writer-floor'
import { startOrcadWithHost } from '../../orcad/host-lifecycle/orcad-lifecycle'
import { acquireProfileStateMaintenance } from '../../persistence/profile-state/access/profile-state-access'
import Database from '../../sqlite/sync-database'
import { assertRunChatRetirementCompatibility } from './run-chat-retirement-compatibility'

const newerSchema = expect.objectContaining({ code: 'newer-schema' })
const roots: string[] = []

function dataRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'orca-run-chat-floor-'))
  roots.push(root)
  return root
}

function writeFloor(db: Database.Database, floor: string | Uint8Array): void {
  db.prepare('INSERT OR REPLACE INTO agent_session_store_meta VALUES (?, ?)').run(
    'journal.run-chat-retirement-writer-version',
    floor
  )
}

afterEach(() => {
  for (const root of roots.splice(0).toReversed()) {
    rmSync(root, { recursive: true, force: true })
  }
})

it('requires a committed floor on the journal-owning root across aliases', () => {
  const root = dataRoot()
  const separateRoot = dataRoot()
  const alias = join(separateRoot, 'alias')
  symlinkSync(root, alias, 'junction')
  const path = journalDomainDatabasePath(root)
  const { db } = openJournalDomainDatabase(path)
  try {
    db.pragma('wal_autocheckpoint = 0')
    db.pragma('wal_checkpoint(TRUNCATE)')
    db.exec('BEGIN IMMEDIATE')
    writeFloor(db, '1')
    expect(readJournalRunChatWriterFloor(root)).toBeUndefined()
    db.exec('COMMIT')

    const main = readFileSync(path)
    const wal = readFileSync(`${path}-wal`)
    expect(wal.length).toBeGreaterThan(0)
    expect(() => assertRunChatRetirementCompatibility(root)).toThrow(newerSchema)
    expect(() => assertRunChatRetirementCompatibility(alias)).toThrow(newerSchema)
    expect(() => assertRunChatRetirementCompatibility(separateRoot)).not.toThrow()
    expect(existsSync(journalDomainDatabasePath(separateRoot))).toBe(false)
    expect(readFileSync(path)).toEqual(main)
    expect(readFileSync(`${path}-wal`)).toEqual(wal)
  } finally {
    db.close()
  }
})

it('distinguishes absent floors from unreadable or invalid values without refusing either', () => {
  const root = dataRoot()
  const path = journalDomainDatabasePath(root)
  expect(readJournalRunChatWriterFloor(root)).toBeUndefined()
  writeFileSync(path, 'unreadable database')
  expect(readJournalRunChatWriterFloor(root)).toBeNull()
  expect(() => assertRunChatRetirementCompatibility(root)).not.toThrow()
  rmSync(path)
  const db = new Database(path)
  try {
    db.exec('CREATE TABLE unrelated (value TEXT)')
    expect(readJournalRunChatWriterFloor(root)).toBeUndefined()
    db.exec('CREATE TABLE agent_session_store_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
    expect(readJournalRunChatWriterFloor(root)).toBeUndefined()
    for (const invalid of [
      '-1',
      '01',
      '1e0',
      '1\n',
      '9007199254740992',
      '9'.repeat(400),
      Uint8Array.of(1)
    ]) {
      writeFloor(db, invalid)
      expect(readJournalRunChatWriterFloor(root)).toBeNull()
      expect(() => assertRunChatRetirementCompatibility(root)).not.toThrow()
    }
    writeFloor(db, '0')
    expect(() => assertRunChatRetirementCompatibility(root)).not.toThrow()
    writeFloor(db, '9007199254740991')
    expect(() => assertRunChatRetirementCompatibility(root)).toThrow(newerSchema)
  } finally {
    db.close()
  }
})

it('refuses headless activation before serving a profile and releases offline recovery admission', async () => {
  const root = dataRoot()
  const { db } = openJournalDomainDatabase(journalDomainDatabasePath(root))
  try {
    writeFloor(db, '1')
  } finally {
    db.close()
  }
  await expect(
    startOrcadWithHost(
      root,
      async () => {
        throw new Error('Unexpected runtime activation')
      },
      () => {}
    )
  ).rejects.toThrow(newerSchema)

  const maintenance = acquireProfileStateMaintenance(root)
  try {
    expect(readJournalRunChatWriterFloor(root)).toBe(1)
  } finally {
    maintenance.release()
  }
})
