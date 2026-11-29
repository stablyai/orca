import { readlink } from 'node:fs/promises'
import os from 'node:os'
import { runProcess } from '@orca/process-host'
import { enumerateWindowsProcessResources } from './windows-process-resource-collector'
import { getProcessMemoryMetric } from './process-memory-metric'
import {
  isFootprintSampleFresh,
  readDarwinProcessFootprints,
  type FootprintSample
} from './darwin-process-footprint'
import {
  buildProcessIndex,
  executableBasename,
  parsePsOutput,
  type ProcIndex,
  type ProcRow
} from './process-index'

const PS_EXEC_TIMEOUT_MS = 5_000
const PS_MAX_BUFFER = 10 * 1024 * 1024

/** One whole-host sweep with per-process memory; spawns ps or PowerShell, so callers bound the rate. */
export async function enumerateHostProcesses(
  options: {
    trackCpu?: boolean
    withNames?: boolean
    withStartTimes?: boolean
    admitFootprint?: (sample: FootprintSample | null) => boolean
  } = {}
): Promise<ProcIndex> {
  const platform = os.platform()
  const withNames = options.withNames ?? false
  const [rows, captured] = await Promise.all([
    platform === 'win32'
      ? enumerateWindowsProcessResources({
          trackCpu: options.trackCpu ?? true,
          withNames,
          withStartTimes: options.withStartTimes ?? false
        })
      : enumerateUnix(withNames ? PS_NAME_COLUMN[platform] : undefined),
    platform === 'darwin' ? readDarwinProcessFootprints() : Promise.resolve(null)
  ])
  const sample = captured && isFootprintSampleFresh(captured) ? captured : null
  const admitted = platform === 'darwin' && (options.admitFootprint?.(sample) ?? true)
  return buildProcessIndex(rows, admitted ? sample : null, getProcessMemoryMetric(platform))
}

// comm= is retitlable (macOS argv[0], Linux PR_SET_NAME) and can hold secrets. macOS ucomm= is
// the kernel name; Linux has no such column, so readExecutableNames reads /proc/<pid>/exe instead.
const PS_NAME_COLUMN: Partial<Record<NodeJS.Platform, string>> = { darwin: 'ucomm=' }

async function enumerateUnix(nameColumn: string | undefined): Promise<ProcRow[]> {
  // Force dot decimals: parseFloat silently truncates locale-formatted comma values.
  try {
    const result = await runProcess({
      program: 'ps',
      args: ['-eo', nameColumn ? `pid=,ppid=,pcpu=,rss=,${nameColumn}` : 'pid=,ppid=,pcpu=,rss='],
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

const READLINK_TIMEOUT_MS = 1_000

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
  await Promise.all(
    rows.map(async (row) => {
      // Unreadable (another user's process, exited): leave the name unknown.
      const target = await withTimeout(readlink(`/proc/${row.pid}/exe`), READLINK_TIMEOUT_MS)
      const name = executableBasename(target?.replace(/ \(deleted\)$/, ''))
      if (name) {
        row.name = name
      }
    })
  )
}
