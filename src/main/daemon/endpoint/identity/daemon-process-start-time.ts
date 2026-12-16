import { readFileSync } from 'node:fs'
import { endianness } from 'node:os'
import {
  getProcessOutputFields,
  iterateProcessOutputLines
} from '../../../../shared/process-observation/process-output-field-scanner'
import { getPsProcessIdentity } from './daemon-process-identity-query'

export const START_TIME_TOLERANCE_MS = 1_500

const AT_NULL = 0
const AT_CLKTCK = 17

let cachedLinuxTicksPerSecond: number | null = null

export function parseLinuxAuxvClkTck(
  auxv: Buffer,
  options?: { wordSize?: 4 | 8; littleEndian?: boolean }
): number | null {
  const wordSize =
    options?.wordSize ?? (process.arch.includes('64') || process.arch === 's390x' ? 8 : 4)
  const littleEndian = options?.littleEndian ?? endianness() === 'LE'
  const pairBytes = wordSize * 2
  const readWord = (offset: number): number => {
    if (wordSize === 8) {
      return Number(littleEndian ? auxv.readBigUInt64LE(offset) : auxv.readBigUInt64BE(offset))
    }
    return littleEndian ? auxv.readUInt32LE(offset) : auxv.readUInt32BE(offset)
  }
  for (let offset = 0; offset + pairBytes <= auxv.length; offset += pairBytes) {
    const type = readWord(offset)
    const value = readWord(offset + wordSize)
    if (type === AT_NULL) {
      break
    }
    if (type === AT_CLKTCK) {
      return Number.isSafeInteger(value) && value > 0 ? value : null
    }
  }
  return null
}

// Read AT_CLKTCK from procfs instead of forking getconf synchronously on the main thread.
function getLinuxTicksPerSecond(): number | null {
  if (cachedLinuxTicksPerSecond !== null) {
    return cachedLinuxTicksPerSecond
  }
  try {
    const ticksPerSecond = parseLinuxAuxvClkTck(readFileSync('/proc/self/auxv'))
    if (ticksPerSecond !== null) {
      cachedLinuxTicksPerSecond = ticksPerSecond
    }
  } catch {
    return null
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

export function startTimeMatches(
  pid: number,
  expectedStartedAtMs: number | null,
  requireStart = false
): boolean {
  return startTimesWithinTolerance(
    getProcessStartedAtMs(pid),
    expectedStartedAtMs,
    START_TIME_TOLERANCE_MS,
    requireStart
  )
}

// Missing times may preserve a live daemon, but cannot authorize a manual restart by PID.
export function startTimesWithinTolerance(
  actualStartedAtMs: number | null,
  expectedStartedAtMs: number | null,
  toleranceMs: number,
  requireStart = false
): boolean {
  if (expectedStartedAtMs === null || actualStartedAtMs === null) {
    return !requireStart
  }
  return Math.abs(actualStartedAtMs - expectedStartedAtMs) <= toleranceMs
}
