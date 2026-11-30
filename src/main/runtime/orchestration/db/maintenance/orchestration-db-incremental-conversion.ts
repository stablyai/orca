import { readFile, rm, stat, statfs, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { spawnProcess } from '@orca/process-host'
import type Database from '../../../../sqlite/sync-database'
import { removeStaleDurableWriteTempFiles } from '../../../../filesystem/durable-file-write'
import { settleWithinMs } from '../../../../startup/quit/quit-teardown-deadline'

const MIB = 1024 * 1024
// Measured 78.7 MiB live in a 133.7 MiB file at ~1.05 s on SSD, well within CONVERSION_BUDGET_MS;
// slower disks still abort atomically at the 2 s kill budget.
const MAX_LIVE_BYTES = 128 * MIB
// The whole conversion, spawn to exit; a slower disk is killed here and SQLite rolls the VACUUM back.
export const CONVERSION_BUDGET_MS = 2_000
// Quit's own wait: the budget plus admission's file checks and the runtime's close.
const QUIT_SLACK_MS = 500

export type IncrementalConversion =
  | { kind: 'none' | 'busy' | 'stopped' | 'failed' }
  | { kind: 'converted'; afterBytes: number; ms: number }
  | { kind: 'reclaimed'; pages: number; ms: number }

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

const markerPath = (filename: string): string => `${filename}-incremental-conversion`

// A slow disk can stop a VACUUM at the budget; each try costs one quit up to 2.5 s, so a file gets this many.
const MAX_TRIES = 3

/** The VACUUMs this file has started; an empty marker is one from a build that allowed a single try. */
async function triesSoFar(filename: string): Promise<number> {
  const text = await readFile(markerPath(filename), 'utf8').catch(() => null)
  return text === null ? 0 : Number.parseInt(text, 10) || 1
}

/** Counted before the try starts, so a quit or crash mid-VACUUM still uses it. */
async function claimTry(filename: string): Promise<boolean> {
  const tries = await triesSoFar(filename)
  return (
    tries < MAX_TRIES &&
    writeFile(markerPath(filename), String(tries + 1), { mode: 0o600 }).then(
      () => true,
      () => false
    )
  )
}

/** Whether this quit may convert: small enough for the budget, room on disk, fewer than three tries so far. */
export async function mayConvertAtQuit(
  filename: string,
  liveBytes: number | null
): Promise<boolean> {
  return (
    liveBytes !== null &&
    liveBytes <= MAX_LIVE_BYTES &&
    (await hasRoomFor(filename, liveBytes)) &&
    (await claimTry(filename))
  )
}

// SQLite runs on a thread, so the child's own timer and the app's closed stdin still stop it mid-VACUUM.
// Its read joins the WAL index before 'ready', so the runtime's close isn't the last and leaves the checkpoint
// here. With no wait on locks, an outside writer makes it busy. In place: every connection sees a normal commit.
const conversionThreadSource = `
const { parentPort, workerData } = require('node:worker_threads');
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(workerData.filename);
db.exec('PRAGMA busy_timeout = 0; PRAGMA temp_store = MEMORY');
db.prepare('SELECT count(*) FROM sqlite_schema').get();
parentPort.postMessage('ready');
parentPort.once('message', () => {
  let code = 0;
  try {
    if (db.prepare('PRAGMA auto_vacuum').get().auto_vacuum === 0) {
      db.exec('PRAGMA auto_vacuum = INCREMENTAL; VACUUM');
    }
  } catch (error) {
    code = [5, 6].includes(error.errcode & 0xff) ? 3 : 1;
  }
  try { db.close(); } catch {}
  parentPort.postMessage(code);
});
`

const conversionChildSource = `
const { Worker } = require('node:worker_threads');
const { filename, budgetMs } = JSON.parse(process.env.ORCA_ORCHESTRATION_CONVERSION);
const stop = () => process.kill(process.pid, 'SIGKILL');
setTimeout(stop, budgetMs);
process.stdin.on('end', stop).on('error', stop);
const thread = new Worker(${JSON.stringify(conversionThreadSource)}, { eval: true, workerData: { filename } });
thread.on('error', () => process.exit(1));
thread.on('message', (message) => {
  if (message === 'ready') {
    process.stdout.write('ready\\n');
    process.stdin.once('data', () => thread.postMessage('go'));
  } else {
    process.exit(message);
  }
});
`

/**
 * At the end of a clean quit: switches a small legacy file to incremental auto-vacuum with one in-place
 * VACUUM in a child process. `closeRuntime` closes every connection of this process once the child holds
 * the file. Killed at the budget, which SQLite rolls back.
 */
export async function convertToIncrementalAtQuit(
  filename: string,
  closeRuntime: (childHoldsFile: () => boolean) => Promise<void>
): Promise<IncrementalConversion> {
  const started = performance.now()
  const result = await runConversionChild(filename, closeRuntime)
  // Only a child that never started cost quit nothing, so only it hands its try back; a busy file used a quit.
  if (result === 'not-started') {
    const tries = await triesSoFar(filename)
    await (
      tries <= 1
        ? rm(markerPath(filename), { force: true })
        : writeFile(markerPath(filename), String(tries - 1), { mode: 0o600 })
    ).catch(() => {})
    return { kind: 'failed' }
  }
  if (result !== 'converted') {
    return { kind: result }
  }
  return {
    kind: 'converted',
    afterBytes: await stat(filename).then(
      (info) => info.size,
      () => 0
    ),
    ms: Math.round(performance.now() - started)
  }
}

async function runConversionChild(
  filename: string,
  closeRuntime: (childHoldsFile: () => boolean) => Promise<void>
): Promise<'not-started' | 'busy' | 'stopped' | 'failed' | 'converted'> {
  let child: ReturnType<typeof spawnProcess>
  try {
    child = spawnProcess({
      program: process.execPath,
      args: ['-e', conversionChildSource],
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        ORCA_ORCHESTRATION_CONVERSION: JSON.stringify({
          filename,
          budgetMs: CONVERSION_BUDGET_MS
        })
      },
      stdio: ['pipe', 'pipe', 'ignore']
    })
  } catch {
    return 'not-started'
  }
  // A child that could not start at all costs nothing, so only that hands its try back.
  let spawnFailed = false
  const exited = new Promise<number | null>((resolve) => {
    child.once('error', () => {
      spawnFailed = child.pid === undefined
      resolve(null)
    })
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
      // A child that stalled before 'ready' held quit for the budget: that try counts.
      return spawnFailed ? 'not-started' : 'stopped'
    }
    const alive = (): boolean => child.exitCode === null && child.signalCode === null
    await closeRuntime(alive)
    if (!alive()) {
      // The budget ran out while the runtime closed; quit waited for it, so the try counts.
      return 'stopped'
    }
    child.stdin?.on('error', () => child.kill('SIGKILL'))
    child.stdin?.write('go\n')
    const code = await exited
    return code === 0 ? 'converted' : code === 3 ? 'busy' : code === null ? 'stopped' : 'failed'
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
  maintainOrchestrationDbForQuit(convert: boolean): Promise<IncrementalConversion>
}

// A quit that only reclaims: 0.1 s of steps, the checkpoint of what they wrote, and a worker start.
const RECLAIM_QUIT_CAP_MS = 500

/**
 * Last step of a clean quit or host stop, after every other teardown settled. `convert` allows the one-time
 * conversion (desktop quits that aren't Windows update installs); free pages return either way. Never throws.
 */
export async function maintainOrchestrationDbAtQuit(
  owner: OrchestrationDbQuitOwner | null | undefined,
  { convert }: { convert: boolean }
): Promise<void> {
  if (!owner) {
    return
  }
  try {
    // Admission's file checks and the runtime's close included; a late child is still killed at exit.
    const settled = await settleWithinMs(
      owner.maintainOrchestrationDbForQuit(convert),
      convert ? CONVERSION_BUDGET_MS + QUIT_SLACK_MS : RECLAIM_QUIT_CAP_MS
    )
    if (settled.outcome !== 'settled') {
      console.warn('[orchestration] database maintenance at quit failed', settled)
    } else if (settled.value.kind !== 'none') {
      console.info('[orchestration] database maintenance at quit', settled.value)
    }
  } catch (error) {
    console.warn('[orchestration] database maintenance at quit failed', error)
  } finally {
    const { closeAttributionOrchestrationReader } =
      await import('../reader-worker/orchestration-reader-client')
    await closeAttributionOrchestrationReader()
  }
}
