// @orca-isolated-worker: starting the headless lifecycle can set shutdown state for the process.
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import type { WorkerOptions } from 'node:worker_threads'
import { afterEach, expect, it, vi } from 'vitest'
import { journalDomainDatabasePath } from '../../native-chat/agent-session-journal/database/journal-database-paths'
import { openJournalDomainDatabase } from '../../native-chat/agent-session-journal/database/journal-domain-database'
import { readJournalRunChatWriterFloor } from '../../native-chat/agent-session-journal/database/journal-run-chat-writer-floor'
import { probeJournalRunChatWriterFloor } from '../../native-chat/agent-session-journal/database/journal-writer-floor-probe'
import { startOrcadWithHost } from '../../orcad/host-lifecycle/orcad-lifecycle'
import { acquireProfileStateMaintenance } from '../../persistence/profile-state/access/profile-state-access'
import Database from '../../sqlite/sync-database'
import type * as WorkerSpawn from '../../worker-threads/worker-thread-spawn'
import { assertRunChatRetirementCompatibility } from './run-chat-retirement-compatibility'

const newerSchema = expect.objectContaining({ code: 'newer-schema' })
const roots: string[] = []

vi.mock('../../worker-threads/worker-thread-spawn', async (importOriginal) => {
  const original = await importOriginal<typeof WorkerSpawn>()
  return {
    ...original,
    // Exercise real SQLite and admission without requiring a generated bundle.
    spawnWorkerThread: (entry: string | URL, options: WorkerOptions) => {
      if (typeof entry !== 'string' || !entry.endsWith('journal-writer-floor-entry.js')) {
        return original.spawnWorkerThread(entry, options)
      }
      const worker = new EventEmitter()
      setImmediate(() => {
        worker.emit('message', readJournalRunChatWriterFloor(String(options.workerData)))
        worker.emit('exit', 0)
      })
      return worker
    }
  }
})

function verifyCompatibility(root: string): Promise<void> {
  return assertRunChatRetirementCompatibility(probeJournalRunChatWriterFloor(root))
}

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

it('requires a committed floor on the journal-owning root across aliases', async () => {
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
    await expect(verifyCompatibility(root)).rejects.toThrow(newerSchema)
    await expect(verifyCompatibility(alias)).rejects.toThrow(newerSchema)
    await expect(verifyCompatibility(separateRoot)).resolves.toBeUndefined()
    expect(existsSync(journalDomainDatabasePath(separateRoot))).toBe(false)
    expect(readFileSync(path)).toEqual(main)
    expect(readFileSync(`${path}-wal`)).toEqual(wal)
  } finally {
    db.close()
  }
})

it('distinguishes absent floors from unreadable or invalid values without refusing either', async () => {
  const root = dataRoot()
  const path = journalDomainDatabasePath(root)
  expect(readJournalRunChatWriterFloor(root)).toBeUndefined()
  writeFileSync(path, 'unreadable database')
  expect(readJournalRunChatWriterFloor(root)).toBeNull()
  await expect(verifyCompatibility(root)).resolves.toBeUndefined()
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
      await expect(verifyCompatibility(root)).resolves.toBeUndefined()
    }
    writeFloor(db, '0')
    await expect(verifyCompatibility(root)).resolves.toBeUndefined()
    writeFloor(db, '9007199254740991')
    await expect(verifyCompatibility(root)).rejects.toThrow(newerSchema)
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
