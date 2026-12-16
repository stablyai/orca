import { readFile } from 'node:fs/promises'
import { parseLinuxStartTicks } from '../agent-hooks/installation/locking/managed-hook-owner-identity'
import {
  inspectProcessLiveness,
  readLinuxStat,
  readMacosProcessStartedAtMs
} from '../daemon/endpoint/identity/daemon-process-inspection'
import { readWindowsProcessCreationTime } from '../windows/windows-process-table'

export type HeavyCommandOwner = {
  pid: number
  startedAtMs: number | null
  marker: string | null
}

export async function readHeavyCommandOwner(pid = process.pid): Promise<HeavyCommandOwner> {
  let startedAtMs: number | null = null
  let marker: string | null = null
  if (process.platform === 'linux') {
    const [stat, boot] = await Promise.all([
      readLinuxStat(pid),
      readFile('/proc/sys/kernel/random/boot_id', 'utf8').catch(() => null)
    ])
    const ticks = stat.status === 'present' ? parseLinuxStartTicks(stat.value) : null
    const bootId = boot?.trim()
    if (ticks && bootId && /^[a-f0-9-]+$/i.test(bootId)) {
      marker = `linux:${bootId}:${ticks}`
    }
  } else if (process.platform === 'win32') {
    startedAtMs = readWindowsProcessCreationTime(pid)
  } else if (process.platform === 'darwin') {
    startedAtMs = await readMacosProcessStartedAtMs(pid)
  }
  if (startedAtMs !== null) {
    marker = `${process.platform}:${startedAtMs}`
  }
  return { pid, startedAtMs, marker }
}

export async function heavyCommandOwnerExited(
  pid: number,
  marker: string | null,
  updatedAt: number,
  now: number
): Promise<boolean> {
  const liveness = inspectProcessLiveness(pid)
  if (liveness.status === 'exited') {
    return true
  }
  if (liveness.status !== 'live' || marker === null || now - updatedAt < 15_000) {
    return false
  }
  const current = await readHeavyCommandOwner(pid)
  return current.marker !== null && current.marker !== marker
}
