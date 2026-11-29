import { runProcess } from '@orca/process-host'
import { windowsPowerShellPath } from '@orca/process-host/windows-system-binary'
import { readdir, readFile, statfs } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { SystemStats } from '../../shared/diagnostics/system-stats-types'
import { collectHostMemory } from '../memory/host-memory'

type Battery = SystemStats['battery']
type CpuSample = { busy: number; total: number; at: number }

const MIN_CPU_WINDOW_MS = 250
const MAX_CPU_WINDOW_MS = 10_000
// Charge moves slowly and the Windows probe costs a PowerShell launch.
const BATTERY_CACHE_MS = 30_000
const PROBE_TIMEOUT_MS = 3_000
const PROBE_MAX_OUTPUT = 16 * 1024
const WINDOWS_DISCHARGING_STATUSES = new Set([1, 4, 5])

let lastCpuSample: CpuSample | null = null
let batteryCache: { at: number; value: Battery } | null = null

export async function collectSystemStats(): Promise<SystemStats> {
  const [cpuUsage, memory, disk, battery] = await Promise.all([
    readCpuUsagePercent(),
    collectHostMemory(),
    readHomeDisk(),
    readBatteryCached()
  ])
  return {
    hostname: os.hostname(),
    platform: process.platform,
    uptimeSeconds: Math.round(os.uptime()),
    cpu: {
      usagePercent: cpuUsage,
      cores: Math.max(1, os.cpus().length),
      loadAverage1m: process.platform === 'win32' ? null : roundTo(os.loadavg()[0], 2)
    },
    memory: {
      total: memory.totalMemory,
      used: memory.usedMemory,
      usagePercent: roundTo(memory.memoryUsagePercent, 1)
    },
    disk,
    battery
  }
}

export function sampleCpuTimes(cpus: readonly os.CpuInfo[], at: number): CpuSample | null {
  if (cpus.length === 0) {
    return null
  }
  let busy = 0
  let total = 0
  for (const { times } of cpus) {
    const all = times.user + times.nice + times.sys + times.idle + times.irq
    busy += all - times.idle
    total += all
  }
  return { busy, total, at }
}

export function cpuUsageBetween(previous: CpuSample, current: CpuSample): number | null {
  const total = current.total - previous.total
  if (total <= 0) {
    return null
  }
  const busy = Math.min(total, Math.max(0, current.busy - previous.busy))
  return roundTo((busy / total) * 100, 1)
}

// Measures since the last request so a polling phone sees its whole interval, not a blip.
async function readCpuUsagePercent(): Promise<number | null> {
  let previous = lastCpuSample
  if (!previous || Date.now() - previous.at > MAX_CPU_WINDOW_MS) {
    previous = sampleCpuTimes(os.cpus(), Date.now())
    lastCpuSample = previous
  }
  if (!previous) {
    return null
  }
  const wait = MIN_CPU_WINDOW_MS - (Date.now() - previous.at)
  if (wait > 0) {
    await new Promise((resolve) => setTimeout(resolve, wait))
  }
  const current = sampleCpuTimes(os.cpus(), Date.now())
  if (!current) {
    return null
  }
  lastCpuSample = current
  return cpuUsageBetween(previous, current)
}

async function readHomeDisk(): Promise<SystemStats['disk']> {
  try {
    const stats = await statfs(os.homedir())
    return { total: stats.blocks * stats.bsize, free: stats.bavail * stats.bsize }
  } catch {
    return null
  }
}

async function readBatteryCached(): Promise<Battery> {
  if (batteryCache && Date.now() - batteryCache.at < BATTERY_CACHE_MS) {
    return batteryCache.value
  }
  const value = await readBattery().catch(() => null)
  batteryCache = { at: Date.now(), value }
  return value
}

async function readBattery(): Promise<Battery> {
  if (process.platform === 'darwin') {
    return parsePmsetBattery(await probe('/usr/bin/pmset', ['-g', 'batt']))
  }
  if (process.platform === 'win32') {
    const script =
      'Get-CimInstance Win32_Battery | Select-Object -First 1 EstimatedChargeRemaining,BatteryStatus | ConvertTo-Json -Compress'
    return parseWindowsBattery(
      await probe(windowsPowerShellPath(), ['-NoProfile', '-NonInteractive', '-Command', script])
    )
  }
  if (process.platform === 'linux') {
    return readLinuxBattery()
  }
  return null
}

async function probe(program: string, args: string[]): Promise<string> {
  const result = await runProcess({
    program,
    args,
    env: { ...process.env, LC_ALL: 'C', LANG: 'C' },
    timeoutMs: PROBE_TIMEOUT_MS,
    maxOutputBytes: PROBE_MAX_OUTPUT
  })
  return result.code === 0 && !result.timedOut ? result.stdout : ''
}

export function parsePmsetBattery(stdout: string): Battery {
  const match = /InternalBattery[^\n]*?\s(\d{1,3})%/.exec(stdout)
  if (!match) {
    return null
  }
  return {
    percent: clampPercent(Number(match[1])),
    pluggedIn: !stdout.includes("'Battery Power'")
  }
}

export function parseWindowsBattery(stdout: string): Battery {
  try {
    const row: unknown = JSON.parse(stdout.trim())
    if (
      typeof row !== 'object' ||
      row === null ||
      !('EstimatedChargeRemaining' in row) ||
      typeof row.EstimatedChargeRemaining !== 'number'
    ) {
      return null
    }
    const status = 'BatteryStatus' in row ? row.BatteryStatus : null
    return {
      percent: clampPercent(row.EstimatedChargeRemaining),
      pluggedIn: typeof status !== 'number' || !WINDOWS_DISCHARGING_STATUSES.has(status)
    }
  } catch {
    return null
  }
}

export function parseLinuxBattery(capacity: string, status: string): Battery {
  const percent = Number.parseInt(capacity.trim(), 10)
  if (!Number.isFinite(percent)) {
    return null
  }
  return { percent: clampPercent(percent), pluggedIn: status.trim() !== 'Discharging' }
}

async function readLinuxBattery(): Promise<Battery> {
  const root = path.join(path.sep, 'sys', 'class', 'power_supply')
  const names = (await readdir(root).catch(() => [])).filter((name) => name.startsWith('BAT'))
  for (const name of names.sort()) {
    try {
      const [capacity, status] = await Promise.all([
        readFile(path.join(root, name, 'capacity'), 'utf8'),
        readFile(path.join(root, name, 'status'), 'utf8').catch(() => '')
      ])
      const battery = parseLinuxBattery(capacity, status)
      if (battery) {
        return battery
      }
    } catch {
      // A battery without a capacity file says nothing; try the next one.
    }
  }
  return null
}

function clampPercent(value: number): number {
  return Math.min(100, Math.max(0, Math.round(value)))
}

function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits
  return Number.isFinite(value) ? Math.round(value * factor) / factor : 0
}
