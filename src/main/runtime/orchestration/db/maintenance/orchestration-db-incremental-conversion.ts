import { rm, stat, statfs, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { spawnProcess } from '@orca/process-host'
import type Database from '../../../../sqlite/sync-database'
import { removeStaleDurableWriteTempFiles } from '../../../../filesystem/durable-file-write'

const MIB = 1024 * 1024
// 60 MiB live in a 1.8 GB file took 1.4-1.6 s on a fast SSD; larger files keep reusing their free pages.
const MAX_LIVE_BYTES = 32 * MIB
// The whole conversion, spawn to exit; a slower disk is killed here and SQLite rolls the VACUUM back.
export const CONVERSION_BUDGET_MS = 2_000

export type IncrementalConversion =
  | { kind: 'none' | 'busy' | 'stopped' | 'failed' }
  | { kind: 'converted'; beforeBytes: number; afterBytes: number; ms: number }

const FILE_STATE_SQL = `SELECT a.auto_vacuum, p.page_size, c.page_count, f.freelist_count
  FROM pragma_auto_vacuum AS a, pragma_page_size AS p, pragma_page_count AS c, pragma_freelist_count AS f`

/** Page-1 counters on the runtime's connection: the live bytes of a file made before incremental auto-vacuum. */
export function legacyLiveBytes(db: Database.Database): number | null {
  const row = db.prepare(FILE_STATE_SQL).get() ?? {}
  if (Number(row.auto_vacuum) !== 0) {
    return null
  }
  return (Number(row.page_count) - Number(row.freelist_count)) * Number(row.page_size)
}

/** Room for the WAL copy of the live data beside the file, and as much again. */
async function hasRoomFor(filename: string, liveBytes: number): Promise<boolean> {
  try {
    const disk = await statfs(dirname(filename))
    return Number(disk.bavail) * Number(disk.bsize) >= 2 * liveBytes
  } catch {
    return false
  }
}

/** Created only if absent, so a file is tried at most once in its life, whatever the outcome. */
async function claimTheOneAttempt(filename: string): Promise<boolean> {
  return writeFile(`${filename}-incremental-conversion`, '', { flag: 'wx', mode: 0o600 }).then(
    () => true,
    () => false
  )
}

/** Whether this quit may convert: small enough for the budget, room on disk, never tried before. */
export async function mayConvertAtQuit(
  filename: string,
  liveBytes: number | null
): Promise<boolean> {
  return (
    liveBytes !== null &&
    liveBytes <= MAX_LIVE_BYTES &&
    (await hasRoomFor(filename, liveBytes)) &&
    (await claimTheOneAttempt(filename))
  )
}

// Joins the file before the runtime closes, so the runtime's close never checkpoints on main. With no wait on
// locks, an outside writer makes it busy. In place: every connection, outside ones too, sees a normal commit.
const conversionChildSource = `
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(process.env.ORCA_ORCHESTRATION_CONVERSION);
db.exec('PRAGMA busy_timeout = 0; PRAGMA temp_store = MEMORY');
// A read opens the WAL index, so the runtime's close isn't the last and leaves the checkpoint to this child.
db.prepare('SELECT count(*) FROM sqlite_schema').get();
process.stdout.write('ready\\n');
process.stdin.once('end', () => process.exit(4));
process.stdin.once('data', () => {
  let code = 0;
  try {
    if (db.prepare('PRAGMA auto_vacuum').get().auto_vacuum === 0) {
      db.exec('PRAGMA auto_vacuum = INCREMENTAL; VACUUM');
    }
  } catch (error) {
    code = [5, 6].includes(error.errcode & 0xff) ? 3 : 1;
  }
  try { db.close(); } catch {}
  process.exit(code);
});
`

/**
 * At the end of a clean quit: switches a small legacy file to incremental auto-vacuum with one in-place
 * VACUUM in a child process. `closeRuntime` closes every connection of this process once the child holds
 * the file. Killed at the budget, which SQLite rolls back; quit never waits longer.
 */
export async function convertToIncrementalAtQuit(
  filename: string,
  closeRuntime: () => Promise<void>
): Promise<IncrementalConversion> {
  const started = performance.now()
  const beforeBytes = await stat(filename).then(
    (info) => info.size,
    () => 0
  )
  let child: ReturnType<typeof spawnProcess>
  try {
    child = spawnProcess({
      program: process.execPath,
      args: ['-e', conversionChildSource],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', ORCA_ORCHESTRATION_CONVERSION: filename },
      stdio: ['pipe', 'pipe', 'ignore']
    })
  } catch {
    return { kind: 'failed' }
  }
  const exited = new Promise<number | null>((resolve) => {
    child.once('error', () => resolve(null))
    child.once('close', (code) => resolve(code))
  })
  const budget = setTimeout(() => child.kill('SIGKILL'), CONVERSION_BUDGET_MS)
  // Any exit, update installs included: a child left running would hold the app's executable open.
  const killOnExit = (): void => {
    child.kill('SIGKILL')
  }
  process.once('exit', killOnExit)
  try {
    const ready = await new Promise<boolean>((resolve) => {
      child.stdout?.once('data', () => resolve(true))
      void exited.then(() => resolve(false))
    })
    if (!ready) {
      return { kind: 'failed' }
    }
    await closeRuntime()
    child.stdin?.on('error', () => child.kill('SIGKILL'))
    child.stdin?.write('go\n')
    const code = await exited
    if (code !== 0) {
      return { kind: code === 3 ? 'busy' : code === null ? 'stopped' : 'failed' }
    }
    return {
      kind: 'converted',
      beforeBytes,
      afterBytes: await stat(filename).then(
        (info) => info.size,
        () => 0
      ),
      ms: Math.round(performance.now() - started)
    }
  } finally {
    clearTimeout(budget)
    process.off('exit', killOnExit)
    child.kill('SIGKILL')
  }
}

/** What the earlier copy-and-rename compaction left beside the file; never read again. */
export async function removeConversionLeftovers(filename: string): Promise<void> {
  const attempts = `${filename}-compaction-attempts`
  await Promise.all([
    ...[
      `${filename}-compacted`,
      `${filename}-compacted-journal`,
      `${filename}-replaced`,
      attempts
    ].map((path) => rm(path, { force: true }).catch(() => {})),
    removeStaleDurableWriteTempFiles(attempts).catch(() => {})
  ])
}

export type OrchestrationDbQuitOwner = {
  convertOrchestrationDbForQuit(): Promise<IncrementalConversion>
}

/** Last step of a clean desktop quit, after every other teardown settled. Never throws. */
export async function convertOrchestrationDbAtQuit(
  owner: OrchestrationDbQuitOwner | null | undefined
): Promise<void> {
  try {
    const result = await owner?.convertOrchestrationDbForQuit()
    if (result && result.kind !== 'none') {
      console.info('[orchestration] database conversion to incremental auto-vacuum', result)
    }
  } catch (error) {
    console.warn('[orchestration] database conversion failed', error)
  }
}
