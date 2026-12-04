import { mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import * as fs from 'node:fs/promises'
import { runProcess } from '@orca/process-host'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { afterEach, expect, it, vi } from 'vitest'
import Database from '../../../sqlite/sync-database'
import {
  applyPendingJournalVacuumSwap,
  readJournalDatabaseStatRevision
} from './journal-domain-vacuum-swap'
import { readPendingSwapManifest } from './journal-domain-vacuum-manifest'
import { JOURNAL_PENDING_COMPACT_FILE } from './journal-domain-vacuum-paths'
import {
  createJournalVacuumRun,
  listPendingJournalVacuumRuns,
  publishJournalVacuumRun,
  removeJournalVacuumRun,
  RETIRED_JOURNAL_FILE,
  sweepRetiredJournalVacuumRuns
} from './journal-vacuum-artifacts'

vi.mock('node:fs/promises', { spy: true })
const files = await vi.importActual<typeof fs>('node:fs/promises')
const directories: string[] = []
const test = it.skipIf(process.platform === 'win32')

afterEach(async () => {
  vi.resetAllMocks()
  vi.restoreAllMocks()
  await Promise.all(
    directories.splice(0).map((dir) => files.rm(dir, { recursive: true, force: true }))
  )
})

async function fixture(wal = true) {
  const directory = await mkdtemp(join(tmpdir(), 'orca-journal-swap-'))
  directories.push(directory)
  const path = join(directory, 'journal.db')
  const db = new Database(path)
  try {
    db.exec(`
      CREATE TABLE journal_items (value TEXT);
      CREATE TABLE agent_session_records (value TEXT);
      CREATE TABLE journal_chat_state (value TEXT);
      CREATE TABLE journal_events (value TEXT);
      CREATE TABLE agent_session_store_meta (key TEXT PRIMARY KEY, value TEXT);
      INSERT INTO journal_items VALUES ('original');
      ${wal ? 'PRAGMA journal_mode = WAL;' : ''}
    `)
  } finally {
    db.close()
  }
  const fileRevision = await readJournalDatabaseStatRevision(path)
  if (!fileRevision) {
    throw new Error('Failed to establish the source revision')
  }
  return { path, directory, fileRevision }
}

async function stage(source: Awaited<ReturnType<typeof fixture>>, itemRowId = 1) {
  const run = await createJournalVacuumRun(source.path)
  const db = new Database(source.path)
  try {
    db.prepare('VACUUM INTO ?').run(run.compactPath)
  } finally {
    db.close()
  }
  const staged = new Database(run.compactPath)
  try {
    staged.exec("UPDATE journal_items SET value = 'compacted'")
  } finally {
    staged.close()
  }
  const compactSize = (await fs.stat(run.compactPath)).size
  await publishJournalVacuumRun(run, {
    version: 1,
    compactFile: JOURNAL_PENDING_COMPACT_FILE,
    doneStamp: 'fixture',
    beforeBytes: Number(source.fileRevision.size),
    compactSize,
    fileRevision: {
      ...source.fileRevision,
      changeCounter: (await readFile(source.path)).readUInt32BE(24)
    },
    logicalRevision: {
      maxItemRowId: itemRowId,
      maxRecordRowId: 0,
      maxChatRowId: 0,
      maxEventRowId: 0,
      maxMetaRowId: 0
    }
  })
  return run
}

function readValue(path: string): unknown {
  const db = new Database(path, { readonly: true })
  try {
    return db.prepare('SELECT value FROM journal_items WHERE rowid = 1').get()?.value
  } finally {
    db.close()
  }
}

test('delayed invalidation of one generation keeps a newer stage and expiry reaps it without restart', async () => {
  const source = await fixture(false)
  const first = await stage(source)
  const deleting = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  vi.mocked(rm).mockImplementationOnce(async (...args) => {
    deleting.resolve()
    await resume.promise
    await files.rm(...args)
  })
  const removal = removeJournalVacuumRun(first)
  try {
    await deleting.promise
    expect(await applyPendingJournalVacuumSwap(source.path, first)).toEqual({ status: 'none' })
    const second = await stage(source)
    resume.resolve()
    await removal
    expect(await readPendingSwapManifest(second.compactPath)).toMatchObject({
      doneStamp: 'fixture'
    })
    expect(await readValue(second.compactPath)).toBe('compacted')
    const now = (await fs.stat(second.directory)).mtimeMs + 25 * 60 * 60_000
    expect(await listPendingJournalVacuumRuns(source.path, { now })).toEqual([])
    expect(await readdir(dirname(second.directory))).toEqual([basename(second.directory)])
    expect(await listPendingJournalVacuumRuns(source.path, { now, reap: true })).toEqual([])
    expect(await readdir(dirname(second.directory))).toEqual([])
  } finally {
    resume.resolve()
    await removal
  }
})

test('rejects a revision sampled across replacement of the canonical inode and its WAL', async () => {
  const source = await fixture(false)
  const newer = await fixture(false)
  await writeFile(`${source.path}-wal`, 'old WAL')
  vi.mocked(fs.lstat).mockImplementationOnce(async (path, options) => {
    const previous = await files.lstat(path, options)
    await files.rename(newer.path, source.path)
    await files.rm(`${source.path}-wal`)
    return previous
  })
  expect(await readJournalDatabaseStatRevision(source.path)).toBeUndefined()
})

test('the expiry sweep cleans a lost child exit notification without racing a live producer', async () => {
  const source = await fixture(false)
  const incomplete = await createJournalVacuumRun(source.path)
  const producer = 2_147_483_646
  await writeFile(join(incomplete.directory, `copy-${producer}`), '')
  await writeFile(incomplete.compactPath, 'partial file')
  const root = dirname(incomplete.directory)
  const now = (await fs.stat(incomplete.directory)).mtimeMs + 25 * 60 * 60_000
  await listPendingJournalVacuumRuns(source.path, { now, reap: true, isDead: () => false })
  expect(await readdir(root)).toEqual([basename(incomplete.directory)])
  await listPendingJournalVacuumRuns(source.path, {
    now,
    reap: true,
    isDead: (pid) => pid === producer
  })
  expect(await readdir(root)).toEqual([])
})

test('rejects both a logical-only mismatch and a checkpointed update with the same rowid', async () => {
  const source = await fixture()
  const mismatched = await stage(source, 2)
  expect(await applyPendingJournalVacuumSwap(source.path, mismatched)).toEqual({
    status: 'discarded',
    reason: 'logical-revision-changed'
  })
  const staged = await stage(source)
  const other = new Database(source.path)
  try {
    other.exec("UPDATE journal_items SET value = 'new commit'; PRAGMA wal_checkpoint(TRUNCATE)")
  } finally {
    other.close()
  }
  expect(await applyPendingJournalVacuumSwap(source.path, staged)).toMatchObject({
    status: 'discarded',
    reason: 'file-revision-changed'
  })
  expect(readValue(source.path)).toBe('new commit')
})

test('an outside writer cannot commit before rename and its new WAL survives old SQLite close', async () => {
  const source = await fixture()
  const run = await stage(source)
  let newOwner: Database.Database | undefined
  try {
    const result = await applyPendingJournalVacuumSwap(source.path, run, async (from, to) => {
      const contender = await runProcess({
        program: process.execPath,
        args: [
          '-e',
          "const db = new (require('node:sqlite').DatabaseSync)(process.argv[1]); " +
            'db.exec("PRAGMA busy_timeout = 0; UPDATE journal_items SET value = \'lost\'")',
          String(to)
        ],
        timeoutMs: 5000
      })
      expect(contender.code).toBe(1)
      expect(contender.stderr).toMatch(/locked/i)
      await rename(from, to)
      newOwner = new Database(to, { timeout: 0 })
      newOwner.exec("PRAGMA journal_mode = WAL; UPDATE journal_items SET value = 'new owner'")
    })
    expect(result).toMatchObject({ status: 'swapped' })
    expect((await fs.stat(`${source.path}-wal`)).size).toBeGreaterThan(0)
    expect(readValue(source.path)).toBe('new owner')
  } finally {
    newOwner?.close()
  }
  await sweepRetiredJournalVacuumRuns(source.path)
  expect(await readdir(dirname(run.directory))).toEqual([])
})

test('post-rename sync uses the original descriptor and preserves recovery when the path moves', async () => {
  const source = await fixture()
  const run = await stage(source)
  const moved = `${source.directory}-moved`
  directories.push(moved)
  const sync = vi.fn()
  const directoryId = (await files.stat(source.directory, { bigint: true })).ino
  vi.mocked(fs.open).mockImplementation(async (...args) => {
    const handle = await files.open(...args)
    if (args[0] === source.directory) {
      const syncOriginal = handle.sync.bind(handle)
      vi.spyOn(handle, 'sync').mockImplementation(async () => {
        sync((await handle.stat({ bigint: true })).ino)
        await syncOriginal()
      })
    }
    return handle
  })
  let retiredPath = ''
  const result = await applyPendingJournalVacuumSwap(source.path, run, async (from, to) => {
    await rename(from, to)
    retiredPath = join(
      moved,
      '.journal-domain-compaction',
      basename(dirname(String(from))),
      RETIRED_JOURNAL_FILE
    )
    await rename(source.directory, moved)
    await fs.mkdir(source.directory)
    await writeFile(source.path, 'decoy')
  })
  expect(result).toMatchObject({ status: 'unconfirmed' })
  expect(sync.mock.calls).toEqual([[directoryId], [directoryId]])
  expect(readValue(join(moved, 'journal.db'))).toBe('compacted')
  expect(readValue(retiredPath)).toBe('original')
  expect(await readFile(source.path, 'utf8')).toBe('decoy')
})

test.each(['before', 'after'])('recovers a process killed %s atomic publication', async (phase) => {
  const source = await fixture()
  const run = await stage(source)
  const bundle = join(source.directory, 'swap.cjs')
  await build({
    entryPoints: [fileURLToPath(new URL('./journal-domain-vacuum-swap.ts', import.meta.url))],
    bundle: true,
    platform: 'node',
    outfile: bundle
  })
  const result = await runProcess({
    program: process.env.ORCA_VACUUM_PROOF_RUNTIME || process.execPath,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    args: [
      '-e',
      `
        const { readFileSync } = require('node:fs');
        const { rename } = require('node:fs/promises');
        const { applyPendingJournalVacuumSwap } = require(process.argv[1]);
        const { path, run } = JSON.parse(readFileSync(0, 'utf8'), (key, value) =>
          key === 'dev' || key === 'ino' ? BigInt(value) : value);
        applyPendingJournalVacuumSwap(path, run, async (from, to) => {
          if (process.argv[2] === 'after') await rename(from, to);
          process.kill(process.pid, 'SIGKILL');
        }).then(result => console.error(JSON.stringify(result)));
      `,
      bundle,
      phase
    ],
    input: JSON.stringify({ path: source.path, run }, (_, value) =>
      typeof value === 'bigint' ? value.toString() : value
    ),
    timeoutMs: 5000
  })
  expect(result.signal, result.stderr).toBe('SIGKILL')
  expect(result.timedOut).toBe(false)
  expect(readValue(source.path)).toBe(phase === 'after' ? 'compacted' : 'original')
  const root = dirname(run.directory)
  const [retired] = await readdir(root)
  expect(readValue(join(root, retired, RETIRED_JOURNAL_FILE))).toBe('original')
  await sweepRetiredJournalVacuumRuns(source.path)
  expect(await readdir(root)).toEqual([])
})

test('a failed durability sync leaves the replacement visible and preserves its retired source', async () => {
  const source = await fixture()
  const run = await stage(source)
  let renamed = false
  vi.mocked(fs.open).mockImplementation(async (...args) => {
    const handle = await files.open(...args)
    if (args[0] === source.directory) {
      const sync = handle.sync.bind(handle)
      vi.spyOn(handle, 'sync').mockImplementation(async () => {
        if (renamed) {
          throw new Error('injected fsync failure')
        }
        await sync()
      })
    }
    return handle
  })
  expect(
    await applyPendingJournalVacuumSwap(source.path, run, async (from, to) => {
      await rename(from, to)
      renamed = true
    })
  ).toEqual({ status: 'unconfirmed', reason: 'swap-sync-failed' })
  expect(readValue(source.path)).toBe('compacted')
  const root = dirname(run.directory)
  const [retired] = await readdir(root)
  expect(readValue(join(root, retired, RETIRED_JOURNAL_FILE))).toBe('original')
  renamed = false
  const displaced = join(source.directory, 'displaced.db')
  await rename(source.path, displaced)
  await sweepRetiredJournalVacuumRuns(source.path)
  expect(await readdir(root)).toEqual([retired])
  await rename(displaced, source.path)
  await sweepRetiredJournalVacuumRuns(source.path)
  expect(await readdir(root)).toEqual([])
})
