import { runProcess } from '@orca/process-host'
import type { ProcessResult } from '@orca/process-host/process-spec'
import { readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import type {
  HostAvailableMemorySource,
  HostMemory
} from '../../shared/diagnostics/process-stats-types'

const MEMORY_PRESSURE_TIMEOUT_MS = 1_000
const MEMORY_PRESSURE_MAX_BUFFER = 64 * 1024
const MEMORY_PRESSURE_RETRY_BASE_MS = 30_000
const MEMORY_PRESSURE_RETRY_MAX_MS = 5 * 60_000
const KIB = 1024

let darwinAvailabilitySupported = true
let darwinRetryAt = 0
let darwinRetryDelayMs = 0
let linuxAvailabilitySupported = true

export async function collectHostMemory(): Promise<HostMemory> {
  const { total, free, available, source } = await readHostMemory()
  const used = Math.max(0, total - available)

  return {
    totalMemory: total,
    freeMemory: free,
    availableMemory: available,
    availableMemorySource: source,
    usedMemory: used,
    memoryUsagePercent: total > 0 ? (used / total) * 100 : 0,
    cpuCoreCount: Math.max(1, os.cpus().length),
    loadAverage1m: nonNegativeNumber(os.loadavg()[0])
  }
}

/** collectHostMemory's used and total alone, without its per-core CPU read. */
export async function readHostMemoryUse(): Promise<Pick<HostMemory, 'usedMemory' | 'totalMemory'>> {
  const { total, available } = await readHostMemory()
  return { usedMemory: Math.max(0, total - available), totalMemory: total }
}

async function readHostMemory(): Promise<{
  total: number
  free: number
  available: number
  source: HostAvailableMemorySource
}> {
  const total = nonNegativeNumber(os.totalmem())
  const free = Math.min(total, nonNegativeNumber(os.freemem()))
  const preferred = await readAvailableMemory(os.platform(), total)
  return {
    total,
    free,
    available: Math.min(total, Math.max(free, preferred?.bytes ?? free)),
    source: preferred?.source ?? 'free-memory'
  }
}

export function parseDarwinAvailableMemory(stdout: string, total: number): number | null {
  const match = /System-wide memory free percentage:\s*(\d+)%/.exec(stdout)
  const percentage = Number.parseInt(match?.[1] ?? '', 10)
  if (!Number.isFinite(percentage) || percentage < 0 || percentage > 100 || total <= 0) {
    return null
  }
  return Math.round((total * percentage) / 100)
}

export function parseLinuxAvailableMemory(meminfo: string): number | null {
  const match = /^MemAvailable:\s*(\d+)\s+kB$/m.exec(meminfo)
  const kib = Number.parseInt(match?.[1] ?? '', 10)
  if (!Number.isSafeInteger(kib) || kib < 0 || kib > Number.MAX_SAFE_INTEGER / KIB) {
    return null
  }
  return kib * KIB
}

async function readAvailableMemory(
  platform: NodeJS.Platform,
  total: number
): Promise<{ bytes: number; source: HostAvailableMemorySource } | null> {
  if (platform === 'darwin' && darwinAvailabilitySupported && performance.now() >= darwinRetryAt) {
    const bytes = await readDarwinAvailableMemory(total)
    if (bytes !== null) {
      return { bytes, source: 'memory-pressure' }
    }
  }
  if (platform === 'linux' && linuxAvailabilitySupported) {
    const bytes = await readLinuxAvailableMemory()
    if (bytes !== null) {
      return { bytes, source: 'proc-meminfo' }
    }
  }
  return null
}

async function readDarwinAvailableMemory(total: number): Promise<number | null> {
  let result: ProcessResult
  try {
    result = await runProcess({
      program: '/usr/bin/memory_pressure',
      args: ['-Q'],
      env: { ...process.env, LC_ALL: 'C', LANG: 'C' },
      maxOutputBytes: MEMORY_PRESSURE_MAX_BUFFER,
      timeoutMs: MEMORY_PRESSURE_TIMEOUT_MS
    })
  } catch (error) {
    // Why: only a missing command is permanent; spawn failures under memory pressure are not.
    darwinAvailabilitySupported = !isDefinitiveAbsence(error)
    return deferDarwinProbe()
  }
  // Why: a probe that was slow or killed under memory pressure says nothing about support.
  if (result.timedOut || result.signal !== null) {
    return deferDarwinProbe()
  }
  const available = result.code === 0 ? parseDarwinAvailableMemory(result.stdout, total) : null
  darwinAvailabilitySupported = available !== null
  darwinRetryDelayMs = 0
  return available
}

// Why: under sustained pressure every probe times out; back off instead of spawning one per poll.
function deferDarwinProbe(): null {
  darwinRetryDelayMs = Math.min(
    MEMORY_PRESSURE_RETRY_MAX_MS,
    darwinRetryDelayMs * 2 || MEMORY_PRESSURE_RETRY_BASE_MS
  )
  darwinRetryAt = performance.now() + darwinRetryDelayMs
  return null
}

async function readLinuxAvailableMemory(): Promise<number | null> {
  let meminfo: string
  try {
    meminfo = await readFile(path.join(path.sep, 'proc', 'meminfo'), 'utf8')
  } catch (error) {
    // Non-procfs Linux hosts use Node's memory value; other read errors are transient.
    linuxAvailabilitySupported = !isDefinitiveAbsence(error)
    return null
  }
  const available = parseLinuxAvailableMemory(meminfo)
  linuxAvailabilitySupported = available !== null
  return available
}

function nonNegativeNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : 0
}
