import { readlink } from 'node:fs/promises'
import os from 'node:os'
import { runProcess } from '@orca/process-host'
import { forEachWithConcurrency } from '../../shared/concurrency/map-with-concurrency'
import { enumerateWindowsProcessResources } from './windows-process-resource-collector'
import { getProcessMemoryMetric } from './process-memory-metric'
import { readDarwinProcessFootprints } from './darwin-process-footprint'
import {
  buildProcessIndex,
  executableBasename,
  parsePsOutput,
  type ProcIndex,
  type ProcRow
} from './process-index'

const PS_EXEC_TIMEOUT_MS = 5_000
const PS_MAX_BUFFER = 10 * 1024 * 1024
const PS_COLUMNS = ['-o', 'pid=', '-o', 'ppid=', '-o', 'pcpu=', '-o', 'rss=']

/** One whole-host sweep with per-process memory; spawns ps or PowerShell, so callers bound the rate. */
export async function enumerateHostProcesses(
  options: { trackCpu?: boolean; withNames?: boolean; withStartTimes?: boolean | 'optional' } = {}
): Promise<ProcIndex> {
  const platform = os.platform()
  const withNames = options.withNames ?? false
  const sweepStartedAt = performance.now()
  const [rows, sample] = await Promise.all([
    platform === 'win32'
      ? enumerateWindowsProcessResources({
          trackCpu: options.trackCpu ?? true,
          withNames,
          withStartTimes: options.withStartTimes ?? false
        })
      : enumerateUnix(withNames ? PS_NAME_COLUMN[platform] : undefined),
    platform === 'darwin' ? readDarwinProcessFootprints() : Promise.resolve(null)
  ])
  return {
    ...buildProcessIndex(rows, sample?.footprints ?? null, getProcessMemoryMetric(platform)),
    // Diagnostics can reuse a table, but a new terminal reading needs a table from this sweep.
    footprintCollectedAt:
      sample && sample.startedAt >= sweepStartedAt ? sample.collectedAt : undefined
  }
}

// comm= is retitlable (macOS argv[0], Linux PR_SET_NAME) and can hold secrets. macOS ucomm= is
// the kernel name; Linux has no such column, so readExecutableNames reads /proc/<pid>/exe instead.
const PS_NAME_COLUMN: Partial<Record<NodeJS.Platform, string>> = { darwin: 'ucomm=' }

async function enumerateUnix(nameColumn: string | undefined): Promise<ProcRow[]> {
  // Force dot decimals: parseFloat silently truncates locale-formatted comma values.
  try {
    const result = await runProcess({
      program: 'ps',
      // One -o per column: procps-ng 3.3.10 (CentOS 7) reads `-eo pid=,ppid=` as pid titled ",ppid=".
      args: ['-e', ...PS_COLUMNS, ...(nameColumn ? ['-o', nameColumn] : [])],
      maxOutputBytes: PS_MAX_BUFFER,
      timeoutMs: PS_EXEC_TIMEOUT_MS,
      env: { ...process.env, LC_ALL: 'C', LANG: 'C' }
    })
    if (result.timedOut || result.outputTruncated || result.code !== 0) {
      throw new Error(`ps exited ${result.code ?? 'on timeout'}`)
    }
    return parsePsOutput(result.stdout, nameColumn !== undefined)
  } catch (err) {
    console.warn('[memory] ps enumeration failed', err)
    return []
  }
}

const EXECUTABLE_NAMES_TIMEOUT_MS = 1_000
// Fewer than libuv's four file threads, so a wedged /proc leaves one for the rest of the app.
const MAX_CONCURRENT_READLINKS = 3

// A wedged /proc read must not hold the crash sampler's single in-flight slot forever.
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), ms)
    timer.unref?.()
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      () => {
        clearTimeout(timer)
        resolve(undefined)
      }
    )
  })
}

/** Fill names a sweep could not read safely (Linux) from each executable's own file name. */
export async function readExecutableNames(
  rows: readonly ProcRow[],
  platform: NodeJS.Platform = os.platform()
): Promise<void> {
  if (platform !== 'linux') {
    return
  }
  let expired = false
  const reads = forEachWithConcurrency(rows, MAX_CONCURRENT_READLINKS, async (row) => {
    if (expired) {
      return
    }
    // Unreadable (another user's process, exited) or too late: leave the name unknown.
    const target = await readlink(`/proc/${row.pid}/exe`).catch(() => undefined)
    const name = executableBasename(target?.replace(/ \(deleted\)$/, ''))
    if (name && !expired) {
      row.name = name
    }
  })
  await withTimeout(reads, EXECUTABLE_NAMES_TIMEOUT_MS)
  expired = true
}
