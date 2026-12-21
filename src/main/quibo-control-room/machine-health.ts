import { cpus, freemem, hostname, loadavg, totalmem } from 'node:os'
import type { QuiboMachineHealth, QuiboOrgSummary } from '../../shared/quibo/control-room-types'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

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
  const freeBytes = freemem()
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
