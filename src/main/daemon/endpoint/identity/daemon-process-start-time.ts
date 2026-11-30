import { execFile, execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { promisify } from 'node:util'
import {
  getProcessOutputFields,
  iterateProcessOutputLines
} from '../../../../shared/process-observation/process-output-field-scanner'
import { getPsProcessIdentity, getPsProcessIdentityAsync } from './daemon-process-identity-query'

const execFileAsync = promisify(execFile)

export const START_TIME_TOLERANCE_MS = 1_500

let cachedLinuxTicksPerSecond: number | null = null

// CLK_TCK is fixed for the kernel's lifetime; forking getconf per read blocked the main thread.
function getLinuxTicksPerSecond(): number | null {
  if (cachedLinuxTicksPerSecond !== null) {
    return cachedLinuxTicksPerSecond
  }
  const ticksPerSecond = Number(
    execFileSync('getconf', ['CLK_TCK'], {
      encoding: 'utf8',
      timeout: 1_000
    }).trim()
  )
  if (Number.isFinite(ticksPerSecond) && ticksPerSecond > 0) {
    cachedLinuxTicksPerSecond = ticksPerSecond
  }
  return cachedLinuxTicksPerSecond
}

function getLinuxProcessStartedAtMs(pid: number): number | null {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
    const startTicks = parseLinuxProcStartTicks(stat)
    const bootTimeSeconds = parseLinuxBootTimeSeconds(readFileSync('/proc/stat', 'utf8'))
    const ticksPerSecond = getLinuxTicksPerSecond()
    if (
      !Number.isFinite(startTicks) ||
      !Number.isFinite(bootTimeSeconds) ||
      ticksPerSecond === null
    ) {
      return null
    }
    return bootTimeSeconds * 1000 + (startTicks / ticksPerSecond) * 1000
  } catch {
    return null
  }
}

export function parseLinuxProcStartTicks(stat: string): number {
  const commandEndIndex = stat.lastIndexOf(')')
  if (commandEndIndex === -1) {
    return Number.NaN
  }

  const fields = getProcessOutputFields(stat.slice(commandEndIndex + 1), 20)
  return Number(fields[19])
}

export function parseLinuxBootTimeSeconds(procStat: string): number {
  for (const line of iterateProcessOutputLines(procStat)) {
    if (!line.startsWith('btime ')) {
      continue
    }
    return Number(getProcessOutputFields(line, 2)[1])
  }
  return Number.NaN
}

export function getProcessStartedAtMs(pid: number): number | null {
  if (process.platform === 'linux') {
    return getLinuxProcessStartedAtMs(pid)
  }

  if (process.platform === 'win32') {
    // Verify Windows self-reported readiness time against OS creation time asynchronously.
    return null
  }

  return getPsProcessIdentity(pid)?.startedAtMs ?? null
}

export function startTimeMatches(pid: number, expectedStartedAtMs: number | null): boolean {
  return startTimesWithinTolerance(
    getProcessStartedAtMs(pid),
    expectedStartedAtMs,
    START_TIME_TOLERANCE_MS
  )
}

async function getLinuxTicksPerSecondAsync(): Promise<number | null> {
  if (cachedLinuxTicksPerSecond !== null) {
    return cachedLinuxTicksPerSecond
  }
  const { stdout } = await execFileAsync('getconf', ['CLK_TCK'], {
    encoding: 'utf8',
    timeout: 1_000
  })
  const ticksPerSecond = Number(stdout.trim())
  if (Number.isFinite(ticksPerSecond) && ticksPerSecond > 0) {
    cachedLinuxTicksPerSecond = ticksPerSecond
  }
  return cachedLinuxTicksPerSecond
}

async function getLinuxProcessStartedAtMsAsync(pid: number): Promise<number | null> {
  try {
    const [statText, procStatText, ticksPerSecond] = await Promise.all([
      readFile(`/proc/${pid}/stat`, 'utf8'),
      readFile('/proc/stat', 'utf8'),
      getLinuxTicksPerSecondAsync()
    ])
    const startTicks = parseLinuxProcStartTicks(statText)
    const bootTimeSeconds = parseLinuxBootTimeSeconds(procStatText)
    if (
      !Number.isFinite(startTicks) ||
      !Number.isFinite(bootTimeSeconds) ||
      ticksPerSecond === null
    ) {
      return null
    }
    return bootTimeSeconds * 1000 + (startTicks / ticksPerSecond) * 1000
  } catch {
    return null
  }
}

export async function getProcessStartedAtMsAsync(pid: number): Promise<number | null> {
  if (process.platform === 'linux') {
    return getLinuxProcessStartedAtMsAsync(pid)
  }
  if (process.platform === 'win32') {
    return null
  }
  return (await getPsProcessIdentityAsync(pid))?.startedAtMs ?? null
}

export async function startTimeMatchesAsync(
  pid: number,
  expectedStartedAtMs: number | null
): Promise<boolean> {
  return startTimesWithinTolerance(
    await getProcessStartedAtMsAsync(pid),
    expectedStartedAtMs,
    START_TIME_TOLERANCE_MS
  )
}

// Missing start times must not veto an otherwise matching daemon and risk live sessions.
export function startTimesWithinTolerance(
  actualStartedAtMs: number | null,
  expectedStartedAtMs: number | null,
  toleranceMs: number
): boolean {
  if (expectedStartedAtMs === null || actualStartedAtMs === null) {
    return true
  }
  return Math.abs(actualStartedAtMs - expectedStartedAtMs) <= toleranceMs
}
