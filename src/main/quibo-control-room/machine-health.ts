import { cpus, freemem, hostname, loadavg, totalmem, uptime } from 'node:os'
import { runProcess } from '@orca/process-host'
import type {
  QuiboMachineHealth,
  QuiboOrgSummary,
  QuiboTopProcess
} from '../../shared/quibo/control-room-types'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

async function readCommandStdout(program: string, args: readonly string[]): Promise<string> {
  const { code, stdout } = await runProcess({ program, args, timeoutMs: 2000 })
  if (code !== 0) {
    throw new Error(`${program} exited with ${code}`)
  }
  return stdout
}

const DARWIN_AVAILABLE_KEYS = [
  'Pages free',
  'Pages inactive',
  'Pages speculative',
  'Pages purgeable'
] as const

export function parseDarwinVmStatAvailableBytes(stdout: string): number | null {
  const pageSizeMatch = /page size of (\d+) bytes/i.exec(stdout)
  const pageSize = pageSizeMatch ? Number(pageSizeMatch[1]) : 16384
  if (!Number.isFinite(pageSize) || pageSize <= 0) {
    return null
  }
  let totalPages = 0
  let matchedAny = false
  for (const key of DARWIN_AVAILABLE_KEYS) {
    const match = new RegExp(`^${key}:\\s+(\\d+)\\.`, 'm').exec(stdout)
    if (match) {
      totalPages += Number(match[1])
      matchedAny = true
    }
  }
  if (!matchedAny) {
    return null
  }
  return totalPages * pageSize
}

export function parseDarwinSwapUsageGb(stdout: string): { usedGb: number; totalGb: number } | null {
  const totalMatch = /total\s*=\s*([\d.]+)([MG])/i.exec(stdout)
  const usedMatch = /used\s*=\s*([\d.]+)([MG])/i.exec(stdout)
  if (!totalMatch || !usedMatch) {
    return null
  }
  const toGb = (val: string, unit: string): number => {
    const n = Number(val)
    return unit.toUpperCase() === 'G' ? Math.round(n * 10) / 10 : Math.round((n / 1024) * 10) / 10
  }
  return {
    totalGb: toGb(totalMatch[1], totalMatch[2]),
    usedGb: toGb(usedMatch[1], usedMatch[2])
  }
}

export function parseDfRootGb(
  stdout: string
): { totalGb: number; usedGb: number; freeGb: number } | null {
  const lines = stdout.trim().split(/\r?\n/)
  const dataLine = lines.at(-1)
  if (!dataLine) {
    return null
  }
  const parts = dataLine.trim().split(/\s+/)
  if (parts.length < 4) {
    return null
  }
  const totalKb = Number(parts[1])
  const usedKb = Number(parts[2])
  const availKb = Number(parts[3])
  if (![totalKb, usedKb, availKb].every((n) => Number.isFinite(n) && n >= 0)) {
    return null
  }
  const kbToGb = (kb: number): number => Math.round((kb / 1024 ** 2) * 10) / 10
  return {
    totalGb: kbToGb(totalKb),
    usedGb: kbToGb(usedKb),
    freeGb: kbToGb(availKb)
  }
}

export function parseTopCpuProcesses(stdout: string, limit = 3): QuiboTopProcess[] {
  const rows: QuiboTopProcess[] = []
  for (const rawLine of stdout.split(/\r?\n/).slice(1)) {
    const line = rawLine.trim()
    if (!line) {
      continue
    }
    const match = /^(\d+)\s+([\d.]+)\s+([\d.]+)\s+(.+)$/.exec(line)
    if (!match) {
      continue
    }
    const pid = Number(match[1])
    const cpuPercent = Math.round(Number(match[2]) * 10) / 10
    const memPercent = Math.round(Number(match[3]) * 10) / 10
    const command = match[4].trim().split('/').pop() || match[4].trim()
    if (Number.isFinite(pid) && Number.isFinite(cpuPercent)) {
      rows.push({ pid, command, cpuPercent, memPercent })
    }
    if (rows.length >= limit) {
      break
    }
  }
  return rows
}

let prevCpuTimes: { idle: number; total: number } | null = null

function sampleCpuPercent(load1m: number, coreCount: number): number {
  const list = cpus()
  let idle = 0
  let total = 0
  for (const cpu of list) {
    const t = cpu.times
    idle += t.idle
    total += t.user + t.nice + t.sys + t.idle + t.irq
  }
  const prev = prevCpuTimes
  prevCpuTimes = { idle, total }
  if (prev && total > prev.total) {
    const dIdle = Math.max(0, idle - prev.idle)
    const dTotal = total - prev.total
    return Math.min(100, Math.max(1, Math.round(((dTotal - dIdle) / dTotal) * 100)))
  }
  return Math.min(100, Math.max(1, Math.round((load1m / coreCount) * 100)))
}

async function readAvailableMemoryBytes(totalBytes: number): Promise<number> {
  if (process.platform === 'darwin') {
    try {
      const stdout = await readCommandStdout('vm_stat', [])
      const parsed = parseDarwinVmStatAvailableBytes(stdout)
      if (parsed !== null) {
        return Math.min(totalBytes, Math.max(0, parsed))
      }
    } catch {
      // Fall back to os.freemem() when vm_stat is unavailable.
    }
  }
  return Math.min(totalBytes, Math.max(0, freemem()))
}

async function readSwapUsageGb(): Promise<{ usedGb: number; totalGb: number } | null> {
  if (process.platform !== 'darwin') {
    return null
  }
  try {
    const stdout = await readCommandStdout('sysctl', ['vm.swapusage'])
    return parseDarwinSwapUsageGb(stdout)
  } catch {
    return null
  }
}

async function readDiskRootGb(): Promise<{
  totalGb: number
  usedGb: number
  freeGb: number
} | null> {
  try {
    const stdout = await readCommandStdout('df', ['-k', '/'])
    return parseDfRootGb(stdout)
  } catch {
    return null
  }
}

async function readTopProcesses(): Promise<QuiboTopProcess[]> {
  try {
    const args =
      process.platform === 'darwin'
        ? ['-Arcwwwxo', 'pid,pcpu,pmem,comm']
        : ['-eo', 'pid,pcpu,pmem,comm', '--sort=-pcpu']
    const stdout = await readCommandStdout('ps', args)
    return parseTopCpuProcesses(stdout, 3)
  } catch {
    return []
  }
}

export async function readNotionConnected(
  runtime: OrcaRuntimeService,
  organisationId?: string
): Promise<boolean> {
  try {
    const status = await runtime.notionReadStatus({ organisationId })
    return Boolean(status?.connected)
  } catch {
    return false
  }
}

export async function buildMachineHealth(
  runtime: OrcaRuntimeService,
  orgs: readonly QuiboOrgSummary[],
  workerSlotsMax: number
): Promise<QuiboMachineHealth> {
  const totalBytes = totalmem()
  const [freeBytes, notionConnected, swap, disk, topProcesses] = await Promise.all([
    readAvailableMemoryBytes(totalBytes),
    readNotionConnected(runtime),
    readSwapUsageGb(),
    readDiskRootGb(),
    readTopProcesses()
  ])
  const usedBytes = Math.max(0, totalBytes - freeBytes)
  const coreCount = Math.max(1, cpus().length)
  const loads = loadavg()
  const load1m = Math.round((loads[0] ?? 0) * 100) / 100
  const load5m = Math.round((loads[1] ?? 0) * 100) / 100
  const load15m = Math.round((loads[2] ?? 0) * 100) / 100
  const cpuPercent = sampleCpuPercent(load1m, coreCount)
  const toGb = (bytes: number): number => Math.round((bytes / 1024 ** 3) * 10) / 10
  const activeWorkers = orgs.reduce((sum, o) => sum + o.runningAgentsCount, 0)
  const waitingWorkers = orgs.reduce((sum, o) => sum + (o.waitingAgentsCount ?? 0), 0)
  const firstEngineUrl = orgs[0]?.engineUrl ?? ''
  let address: string | null = null
  if (firstEngineUrl) {
    try {
      address = new URL(firstEngineUrl).hostname
    } catch {
      address = null
    }
  }
  return {
    hostname: hostname().replace(/\.local$/i, ''),
    address,
    cpuPercent,
    memoryUsedGb: toGb(usedBytes),
    memoryTotalGb: toGb(totalBytes),
    memoryFreeGb: toGb(freeBytes),
    memoryFreePercent: totalBytes > 0 ? Math.round((freeBytes / totalBytes) * 100) : 0,
    workerSlotsActive: activeWorkers,
    workerSlotsWaiting: waitingWorkers,
    workerSlotsMax,
    engineOnline: orgs.some((o) => o.online),
    notionConnected,
    loadAvg1m: load1m,
    loadAvg5m: load5m,
    loadAvg15m: load15m,
    uptimeSeconds: Math.floor(uptime()),
    diskUsedGb: disk?.usedGb,
    diskTotalGb: disk?.totalGb,
    diskFreeGb: disk?.freeGb,
    swapUsedGb: swap?.usedGb,
    swapTotalGb: swap?.totalGb,
    topProcesses
  }
}
