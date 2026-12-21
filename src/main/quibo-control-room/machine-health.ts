import { execFile } from 'node:child_process'
import { cpus, freemem, hostname, loadavg, totalmem } from 'node:os'
import { promisify } from 'node:util'
import type { QuiboMachineHealth, QuiboOrgSummary } from '../../shared/quibo/control-room-types'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

const execFileAsync = promisify(execFile)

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

async function readAvailableMemoryBytes(totalBytes: number): Promise<number> {
  if (process.platform === 'darwin') {
    try {
      const { stdout } = await execFileAsync('vm_stat', [], { timeout: 2000 })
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

export async function readNotionConnected(runtime: OrcaRuntimeService): Promise<boolean> {
  try {
    const status = await runtime.notionReadStatus()
    return Boolean(status?.connected)
  } catch {
    return false
  }
}

export async function buildMachineHealth(
  runtime: OrcaRuntimeService,
  orgs: readonly QuiboOrgSummary[]
): Promise<QuiboMachineHealth> {
  const totalBytes = totalmem()
  const freeBytes = await readAvailableMemoryBytes(totalBytes)
  const usedBytes = Math.max(0, totalBytes - freeBytes)
  const coreCount = Math.max(1, cpus().length)
  const load1m = loadavg()[0] ?? 0
  const cpuPercent = Math.min(100, Math.max(1, Math.round((load1m / coreCount) * 100)))
  const toGb = (bytes: number): number => Math.round((bytes / 1024 ** 3) * 10) / 10
  const notionConnected = await readNotionConnected(runtime)
  const activeWorkers = orgs.reduce((sum, o) => sum + o.runningAgentsCount, 0)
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
    workerSlotsMax: 5,
    engineOnline: orgs.some((o) => o.online),
    notionConnected
  }
}
