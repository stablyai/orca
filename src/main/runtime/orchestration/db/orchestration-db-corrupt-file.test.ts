import {
  closeSync,
  copyFileSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
  writeSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import Database from '../../../sqlite/sync-database'
import { OrchestrationDb } from './orchestration-db'
import type * as SchemaMigrate from './schema/migrate'
import './contract-constants'
import './messages/mailbox-routing-page'
import './dispatch-row-writer'
import './attempt-outcome-projection'

const migration = vi.hoisted((): { failures: Error[] } => ({ failures: [] }))

vi.mock('./schema/migrate', async (importOriginal) => {
  const actual = await importOriginal<typeof SchemaMigrate>()
  return {
    ...actual,
    migrate(this: OrchestrationDb): void {
      const failure = migration.failures.shift()
      if (failure) {
        throw failure
      }
      actual.migrate.call(this)
    }
  }
})

let directory: string | undefined
let db: OrchestrationDb | undefined

afterEach(() => {
  migration.failures.length = 0
  db?.close()
  db = undefined
  if (directory) {
    rmSync(directory, { recursive: true, force: true })
  }
})

function corruptAsideNames(directory: string): string[] {
  return readdirSync(directory).filter((name) => /^orchestration\.db\.corrupt-\d+$/.test(name))
}

it('opens a new database and keeps the bytes of an unreadable one', () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  directory = mkdtempSync(join(tmpdir(), 'orca-orchestration-corrupt-'))
  const dbPath = join(directory, 'orchestration.db')
  writeFileSync(dbPath, 'not a sqlite file '.repeat(64))

  db = new OrchestrationDb(dbPath)

  expect(db.db.prepare('SELECT count(*) AS n FROM sqlite_master').get()).toBeTruthy()
  const aside = corruptAsideNames(directory)
  expect(aside).toHaveLength(1)
  expect(readFileSync(join(directory, aside[0]), 'utf8')).toBe('not a sqlite file '.repeat(64))
})

it('keeps the WAL of an unreadable database byte for byte', () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  directory = mkdtempSync(join(tmpdir(), 'orca-orchestration-corrupt-wal-'))
  const dbPath = join(directory, 'orchestration.db')
  const source = new Database(join(directory, 'source.db'))
  source.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA wal_autocheckpoint = 0;
    CREATE TABLE t(v TEXT);
    INSERT INTO t VALUES ('checkpointed');
    PRAGMA wal_checkpoint(TRUNCATE);
    UPDATE t SET v = 'only in the WAL';
  `)
  copyFileSync(join(directory, 'source.db'), dbPath)
  copyFileSync(join(directory, 'source.db-wal'), `${dbPath}-wal`)
  source.close()
  const fd = openSync(dbPath, 'r+')
  writeSync(fd, Buffer.alloc(16, 0x41), 0, 16, 0)
  closeSync(fd)
  const wal = readFileSync(`${dbPath}-wal`)

  db = new OrchestrationDb(dbPath)

  const [aside] = corruptAsideNames(directory)
  expect(readFileSync(join(directory, `${aside}-wal`)).equals(wal)).toBe(true)
})

it.each([
  new Error('database disk image is malformed'),
  Object.assign(new Error('malformed database schema (filler) - incomplete input'), {
    code: 'ERR_SQLITE_ERROR',
    errcode: 11
  })
])('sets aside a database whose migration fails with $message', (failure) => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  directory = mkdtempSync(join(tmpdir(), 'orca-orchestration-malformed-'))
  const dbPath = join(directory, 'orchestration.db')
  migration.failures.push(failure)

  db = new OrchestrationDb(dbPath)

  const aside = corruptAsideNames(directory)
  expect(aside).toHaveLength(1)
  expect(warn).toHaveBeenCalledWith(
    expect.stringContaining(join(directory, aside[0])),
    expect.any(Error)
  )
})

it.each([
  Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' }),
  Object.assign(new Error('database is locked'), { code: 'SQLITE_BUSY' }),
  Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' })
])('rethrows $message and leaves the database in place', (failure) => {
  directory = mkdtempSync(join(tmpdir(), 'orca-orchestration-busy-'))
  const dbPath = join(directory, 'orchestration.db')
  const existing = new OrchestrationDb(dbPath)
  existing.db.exec(`CREATE TABLE kept(v TEXT); INSERT INTO kept VALUES ('kept')`)
  existing.close()
  migration.failures.push(failure)

  expect(() => new OrchestrationDb(dbPath)).toThrow(failure)

  expect(corruptAsideNames(directory)).toHaveLength(0)
  const reopened = new Database(dbPath)
  expect(reopened.prepare('SELECT v FROM kept').get()).toEqual({ v: 'kept' })
  reopened.close()
})
