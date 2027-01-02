// `pnpm test` runs src/main/sqlite on Node, so the Bun-only read-only open runs in a Bun child.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { runProcessSync } from '@orca/process-host'
import { afterEach, expect, it } from 'vitest'
import { resolvePinnedBunExecutable } from '../../../config/scripts/tool-invocation/pinned-bun-executable.mjs'

const directories: string[] = []

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

// Lanes that install with --ignore-scripts (the Alpine artifact lane) keep Bun's placeholder binary.
const bun = resolvePinnedBunExecutable(join(import.meta.dirname, '../../..'), runProcessSync)

const CHILD = `
import { DatabaseSync } from 'node:sqlite'
import { chmodSync, copyFileSync, existsSync, mkdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import SyncDatabase from ${JSON.stringify(pathToFileURL(join(import.meta.dirname, 'sync-database.ts')).href)}

const directory = process.argv.at(-1)
const openedWritable = []
const loadBuiltin = process.getBuiltinModule.bind(process)
process.getBuiltinModule = (name) =>
  name === 'node:sqlite'
    ? {
        ...loadBuiltin(name),
        DatabaseSync: class extends DatabaseSync {
          constructor(path, options) {
            if (options?.readOnly !== true) {
              openedWritable.push(path)
            }
            super(path, options)
          }
        }
      }
    : loadBuiltin(name)
const attempt = (run) => {
  try {
    run()
    return 'ok'
  } catch (error) {
    return error.errcode & 0xff
  }
}
const probe = (reader) => {
  const result = {
    queryOnly: Number(reader.pragma('query_only', { simple: true })),
    read: Number(reader.prepare('SELECT count(*) AS n FROM t').get().n),
    temp: attempt(() => reader.exec('CREATE TEMP TABLE scratch(a)')),
    write: attempt(() => reader.exec('INSERT INTO t VALUES(9)'))
  }
  reader.close()
  return result
}
const seed = (name, journalMode = 'WAL') => {
  const path = join(directory, name)
  const writer = new DatabaseSync(path)
  writer.exec(\`PRAGMA journal_mode = \${journalMode}; CREATE TABLE t(x); INSERT INTO t VALUES(1)\`)
  return { path, writer }
}

const live = seed('live.db')
const liveResult = probe(new SyncDatabase(live.path, { readonly: true }))
live.writer.close()

const closed = seed('closed.db')
closed.writer.close()
const before = statSync(closed.path)
const shmBefore = existsSync(closed.path + '-shm') ? 'present' : 'absent'
const closedResult = {
  ...probe(new SyncDatabase(closed.path, { readonly: true, fileMustExist: true })),
  shmBefore,
  fileUnchanged: statSync(closed.path).mtimeMs === before.mtimeMs && statSync(closed.path).size === before.size
}

const foreignClosed = seed('foreign-closed.db')
foreignClosed.writer.close()
const foreignBefore = statSync(foreignClosed.path)
const foreignShmBefore = existsSync(foreignClosed.path + '-shm') ? 'present' : 'absent'
const foreignClosedResult = {
  ...probe(
    new SyncDatabase(foreignClosed.path, {
      readonly: true,
      fileMustExist: true,
      foreignReadOnly: true
    })
  ),
  shmBefore: foreignShmBefore,
  fileUnchanged:
    statSync(foreignClosed.path).mtimeMs === foreignBefore.mtimeMs &&
    statSync(foreignClosed.path).size === foreignBefore.size
}

const busy = seed('busy.db', 'DELETE')
busy.writer.exec('BEGIN EXCLUSIVE; INSERT INTO t VALUES(2)')
const busyReader = new SyncDatabase(busy.path, { readonly: true })
busy.writer.exec('COMMIT')
const busyResult = probe(busyReader)
busy.writer.close()

// A WAL whose owner died, in a folder where nobody can create the missing -shm.
const orphan = seed('orphan.db')
const lockedFolder = join(directory, 'locked')
mkdirSync(lockedFolder)
for (const suffix of ['', '-wal']) {
  copyFileSync(orphan.path + suffix, join(lockedFolder, 'a.db' + suffix))
}
orphan.writer.close()
chmodSync(lockedFolder, 0o555)
attempt(() => probe(new SyncDatabase(join(lockedFolder, 'a.db'), { foreignReadOnly: true })))
chmodSync(lockedFolder, 0o755)

console.log(
  JSON.stringify({
    openedWritable,
    live: liveResult,
    closed: closedResult,
    foreignClosed: foreignClosedResult,
    busy: busyResult
  })
)
`

// On macOS the plain Bun CLI loads Apple's SQLite, which Orca's programs never use.
it.skipIf(!bun || process.platform === 'darwin')(
  'keeps Bun read-only connections truly read-only, TEMP tables included',
  () => {
    const directory = mkdtempSync(join(tmpdir(), 'orca-sqlite-bun-'))
    directories.push(directory)
    const child = spawnSync(bun!, ['-e', CHILD, directory], {
      encoding: 'utf8',
      timeout: 30_000
    })
    expect(child.stderr).toBe('')
    const SQLITE_READONLY = 8
    const readOnly = { queryOnly: 0, temp: 'ok', write: SQLITE_READONLY }
    expect(JSON.parse(child.stdout)).toEqual({
      // A writable handle could checkpoint or change a database that belongs to another app.
      openedWritable: [],
      live: { ...readOnly, read: 1 },
      closed: { ...readOnly, read: 1, shmBefore: 'absent', fileUnchanged: true },
      foreignClosed: {
        queryOnly: 1,
        temp: SQLITE_READONLY,
        write: SQLITE_READONLY,
        read: 1,
        shmBefore: 'absent',
        fileUnchanged: true
      },
      // A locked probe is not a missing -shm: the reader keeps its handle and reads once unlocked.
      busy: { ...readOnly, read: 2 }
    })
  }
)

const CLOSE_WHILE_READER_OPEN_CHILD = `
import { join } from 'node:path'
import SyncDatabase from ${JSON.stringify(pathToFileURL(join(import.meta.dirname, 'sync-database.ts')).href)}

const directory = process.argv.at(-1)
const dbPath = join(directory, 'concurrent-close.db')
const writer = new SyncDatabase(dbPath, { timeout: 10_000 })
writer.exec('PRAGMA journal_mode = WAL; CREATE TABLE t(x); INSERT INTO t VALUES(1)')

const reader = new SyncDatabase(dbPath, { readonly: true })
reader.exec('BEGIN DEFERRED')
const countBefore = Number(reader.prepare('SELECT count(*) AS n FROM t').get().n)

writer.exec('INSERT INTO t VALUES(2)')
const started = Date.now()
writer.close()
const closeMs = Date.now() - started

reader.exec('COMMIT')
const countAfter = Number(reader.prepare('SELECT count(*) AS n FROM t').get().n)
reader.close()

console.log(JSON.stringify({ countBefore, countAfter, closeMs }))
`

it.skipIf(!bun)('does not block writable close() on concurrent WAL readers under Bun', () => {
  const directory = mkdtempSync(join(tmpdir(), 'orca-sqlite-bun-close-'))
  directories.push(directory)
  const child = spawnSync(bun!, ['-e', CLOSE_WHILE_READER_OPEN_CHILD, directory], {
    encoding: 'utf8',
    timeout: 15_000
  })
  expect(child.stderr).toBe('')
  expect(child.status).toBe(0)
  const result: { countBefore: number; countAfter: number; closeMs: number } = JSON.parse(
    child.stdout
  )
  expect(result.countBefore).toBe(1)
  expect(result.countAfter).toBe(2)
  // PASSIVE checkpoint returns immediately instead of waiting for the 10s busy timeout.
  expect(result.closeMs).toBeLessThan(2_000)
})

const INT64_CONTRACT_CHILD = `
import SyncDatabase from ${JSON.stringify(pathToFileURL(join(import.meta.dirname, 'sync-database.ts')).href)}

const db = new SyncDatabase(':memory:')
const stmt = db.prepare('SELECT ? AS integer')
for (const value of [-(1n << 63n), -(1n << 63n) + 1n, -(1n << 53n), 1n << 53n, (1n << 53n) + 1n, (1n << 63n) - 1n]) {
  for (const kind of ['get', 'all', 'iterate']) {
    let threwRangeError = false
    try {
      if (kind === 'get') stmt.get(value)
      else if (kind === 'all') stmt.all(value)
      else [...stmt.iterate(value)]
    } catch (error) {
      threwRangeError = error instanceof RangeError
    }
    if (!threwRangeError) throw new Error('expected RangeError for ' + value + ' in ' + kind)
  }
  stmt.setReadBigInts(true)
  if (stmt.get(value)?.integer !== value) throw new Error('expected bigint get for ' + value)
  if (stmt.all(value)[0]?.integer !== value) throw new Error('expected bigint all for ' + value)
  if ([...stmt.iterate(value)][0]?.integer !== value) throw new Error('expected bigint iterate for ' + value)
  stmt.setReadBigInts(false)
}
db.exec('CREATE TABLE values_by_type(value); INSERT INTO values_by_type VALUES(CAST(-9223372036854775808 AS REAL))')
const realRow = db.prepare('SELECT value FROM values_by_type').get()
if (realRow?.value !== Number(-(1n << 63n))) throw new Error('expected REAL value to survive number mode')
db.exec('CREATE TABLE items(id INTEGER PRIMARY KEY)')
const rowid = 9007199254740993n
const inserted = db.prepare('INSERT INTO items VALUES(?)').run(rowid)
if (inserted.changes !== 1 || inserted.lastInsertRowid !== rowid) {
  throw new Error('expected exact large rowid on INSERT: ' + JSON.stringify({ changes: String(inserted.changes), rowid: String(inserted.lastInsertRowid) }))
}
const updated = db.prepare('UPDATE items SET id=id').run()
if (updated.changes !== 1 || updated.lastInsertRowid !== rowid) {
  throw new Error('expected exact large rowid on UPDATE: ' + JSON.stringify({ changes: String(updated.changes), rowid: String(updated.lastInsertRowid) }))
}
// Mid-iteration setReadBigInts switches (both false->true and true->false) apply to subsequent yields.
const switchStmt = db.prepare('SELECT 1 AS n UNION ALL SELECT 2 UNION ALL SELECT 9007199254740993')
const itToBig = switchStmt.iterate()
if (itToBig.next().value?.n !== 1) throw new Error('expected initial number yield')
switchStmt.setReadBigInts(true)
if (itToBig.next().value?.n !== 2n) throw new Error('expected switched bigint yield')
if (itToBig.next().value?.n !== 9007199254740993n) throw new Error('expected large bigint yield after switch')
itToBig.return?.()
const itToNum = switchStmt.iterate()
if (itToNum.next().value?.n !== 1n) throw new Error('expected initial bigint yield')
switchStmt.setReadBigInts(false)
if (itToNum.next().value?.n !== 2) throw new Error('expected switched number yield')
let threwAfterSwitch = false
try {
  itToNum.next()
} catch (error) {
  threwAfterSwitch = error instanceof RangeError
}
if (!threwAfterSwitch) throw new Error('expected RangeError after switching back to number mode')
// Overridden SQL changes()/last_insert_rowid() functions must not corrupt or throw during run().
const fnDb = new SyncDatabase(':memory:')
fnDb.exec('CREATE TABLE items(id INTEGER PRIMARY KEY)')
fnDb.function('changes', () => {
  throw new Error('custom changes should not run')
})
fnDb.function('last_insert_rowid', () => 999)
const rowid2 = 9007199254740995n
const isolated = fnDb.prepare('INSERT INTO items VALUES(?)').run(rowid2)
if (isolated.changes !== 1 || isolated.lastInsertRowid !== rowid2) {
  throw new Error('expected isolated write metadata with custom SQL functions')
}
fnDb.close()
db.close()
console.log('ok')
`

it.skipIf(!bun)('preserves 64-bit integer safety and large write rowids under Bun', () => {
  const child = spawnSync(bun!, ['-e', INT64_CONTRACT_CHILD], {
    encoding: 'utf8',
    timeout: 15_000
  })
  expect(child.stderr).toBe('')
  expect(child.status).toBe(0)
  expect(child.stdout.trim()).toBe('ok')
})
