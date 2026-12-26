import { access, constants } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { runProcess } from '@orca/process-host'

// Bundled helper reads phys_footprint via proc_pid_rusage in a few ms, so every 2 s resource poll can use it.
const HELPER_EXECUTABLE = 'orca-process-footprint'
// One `top` sample costs ~0.3-0.6 s of CPU, so without the helper the 2 s resource poll reuses it for this long.
export const DARWIN_FOOTPRINT_REFRESH_MS = 10_000
const SAMPLE_TIMEOUT_MS = 5_000
// Older samples misreport new and exited processes, so callers get RSS instead.
const MAX_SAMPLE_AGE_MS = DARWIN_FOOTPRINT_REFRESH_MS
// A failed source is retried after this, so one timeout does not cost footprints for the session.
const DARWIN_FOOTPRINT_RETRY_MS = 60_000
const SAMPLE_MAX_BUFFER = 4 * 1024 * 1024

const UNIT_BYTES: Record<string, number> = {
  B: 1,
  K: 1024,
  M: 1024 ** 2,
  G: 1024 ** 3,
  T: 1024 ** 4
}

type FootprintSource = {
  program: string
  args: string[]
  refreshMs: number
  parse: (stdout: string) => Map<number, number>
}

type FootprintSample = {
  startedAt: number
  sampledAt: number
  collectedAt: number
  footprints: ReadonlyMap<number, number>
}

let cache: FootprintSample | null = null
let inflight: Promise<FootprintSample | null> | null = null
let helperInstalled: boolean | undefined
let helperRetryAt = 0
let samplingRetryAt = 0

/** Parses the helper's `<pid> <bytes>` lines. */
export function parseHelperFootprints(stdout: string): Map<number, number> {
  const footprints = new Map<number, number>()
  for (const line of stdout.split('\n')) {
    const match = /^(\d+) (\d+)$/.exec(line.trim())
    if (match) {
      footprints.set(Number.parseInt(match[1], 10), Number.parseInt(match[2], 10))
    }
  }
  return footprints
}

/** Parses `top -l 1 -stats pid,mem`; MEM is phys_footprint, the figure Activity Monitor shows. */
export function parseTopFootprints(stdout: string): Map<number, number> {
  const footprints = new Map<number, number>()
  let inTable = false
  for (const line of stdout.split('\n')) {
    if (!inTable) {
      inTable = /^\s*PID\s+MEM\s*$/.test(line)
      continue
    }
    const match = /^\s*(\d+)\s+([\d.]+)([BKMGT])[+-]?\s*$/.exec(line)
    if (!match) {
      continue
    }
    const bytes = Number.parseFloat(match[2]) * UNIT_BYTES[match[3]]
    if (Number.isFinite(bytes) && bytes >= 0) {
      footprints.set(Number.parseInt(match[1], 10), Math.round(bytes))
    }
  }
  return footprints
}

const TOP_SOURCE: FootprintSource = {
  program: '/usr/bin/top',
  args: ['-l', '1', '-stats', 'pid,mem'],
  refreshMs: DARWIN_FOOTPRINT_REFRESH_MS,
  parse: parseTopFootprints
}

async function probeHelper(helperPath: string): Promise<boolean | undefined> {
  try {
    await access(helperPath, constants.X_OK)
    return true
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? error.code : undefined
    // Only definitive absence is cached; a transient probe error is re-probed after the retry window.
    return code === 'ENOENT' || code === 'ENOTDIR' ? false : undefined
  }
}

async function currentSource(now: number): Promise<FootprintSource> {
  if (helperInstalled === false || now < helperRetryAt) {
    return TOP_SOURCE
  }
  const helperPath = join(dirname(process.execPath), HELPER_EXECUTABLE)
  helperInstalled ??= await probeHelper(helperPath)
  if (helperInstalled) {
    return { program: helperPath, args: [], refreshMs: 0, parse: parseHelperFootprints }
  }
  if (helperInstalled === undefined) {
    helperRetryAt = now + DARWIN_FOOTPRINT_RETRY_MS
  }
  return TOP_SOURCE
}

function recentSample(now: number): FootprintSample | null {
  return cache && now - cache.sampledAt <= MAX_SAMPLE_AGE_MS ? cache : null
}

/**
 * Per-pid physical footprint on macOS, or null when unavailable (callers fall back to RSS).
 * `now` is a monotonic clock so a wall-clock change cannot keep a sample fresh or delay a retry.
 */
export async function readDarwinProcessFootprints(
  now: () => number = () => performance.now()
): Promise<FootprintSample | null> {
  const readAt = now()
  if (readAt < samplingRetryAt) {
    return recentSample(readAt)
  }
  const source = await currentSource(readAt)
  if (cache && readAt - cache.sampledAt < source.refreshMs) {
    return cache
  }
  inflight ??= sampleFootprints(source, now).finally(() => {
    inflight = null
  })
  return inflight
}

async function sampleFootprints(
  source: FootprintSource,
  now: () => number
): Promise<FootprintSample | null> {
  const startedAt = now()
  const footprints = await runSource(source)
  if (footprints) {
    // Cache expiry uses monotonic time. Plugins need the original wall-clock measurement.
    cache = { startedAt, sampledAt: now(), collectedAt: Date.now(), footprints }
    return cache
  }
  if (source !== TOP_SOURCE) {
    // A broken helper (quarantined, wrong arch) degrades to the slower top path rather than RSS.
    helperRetryAt = now() + DARWIN_FOOTPRINT_RETRY_MS
    return sampleFootprints(TOP_SOURCE, now)
  }
  const failedAt = now()
  samplingRetryAt = failedAt + DARWIN_FOOTPRINT_RETRY_MS
  return recentSample(failedAt)
}

async function runSource(source: FootprintSource): Promise<Map<number, number> | null> {
  try {
    const result = await runProcess({
      program: source.program,
      args: source.args,
      env: { ...process.env, LC_ALL: 'C', LANG: 'C' },
      maxOutputBytes: SAMPLE_MAX_BUFFER,
      timeoutMs: SAMPLE_TIMEOUT_MS
    })
    const footprints = result.code === 0 && !result.timedOut ? source.parse(result.stdout) : null
    return footprints && footprints.size > 0 ? footprints : null
  } catch {
    // Restricted hosts may lack the helper or top; callers fall back.
    return null
  }
}
