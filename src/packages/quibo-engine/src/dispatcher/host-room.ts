import { runProcess } from '@orca/process-host'
import { statfs } from 'node:fs/promises'
import { freemem, homedir } from 'node:os'
import { CLAIM_HEARTBEAT_MS, type Actor, type EngineContext, type Machine } from '../contracts'
import { activeUsagePause } from './usage-limit'

export type RoomLimits = { minFreeDiskBytes: number; minFreeMemoryBytes: number }

/** macOS counts reclaimable pages as used, so free memory reads low on a healthy Mac. */
async function isMemoryShort(minFreeBytes: number): Promise<boolean> {
  if (process.platform !== 'darwin') {
    return freemem() < minFreeBytes
  }
  try {
    const { stdout } = await runProcess({
      program: '/usr/sbin/sysctl',
      args: ['-n', 'kern.memorystatus_vm_pressure_level'],
      timeoutMs: 5_000
    })
    return Number(stdout.trim()) >= 4
  } catch {
    return false
  }
}

async function isDiskShort(minFreeBytes: number): Promise<boolean> {
  try {
    const disk = await statfs(homedir())
    return disk.bavail * disk.bsize < minFreeBytes
  } catch {
    return false
  }
}

/** Why this machine should not claim, or null. Stable text, so a waiting ticket is not rewritten. */
async function shortOfRoom(limits: RoomLimits): Promise<string | null> {
  if (limits.minFreeDiskBytes > 0 && (await isDiskShort(limits.minFreeDiskBytes))) {
    return 'low disk space'
  }
  if (limits.minFreeMemoryBytes > 0 && (await isMemoryShort(limits.minFreeMemoryBytes))) {
    return 'low memory'
  }
  return null
}

/** Heartbeats the host machine, and says at once when it runs out of or regains room. */
export async function findHost(
  context: EngineContext,
  engineActor: (host?: Machine) => Actor,
  options: RoomLimits & { machineId?: string; secretNames?: string[]; maxConcurrent?: number }
): Promise<{ host?: Machine; machines: Machine[] }> {
  const { machineId, secretNames, maxConcurrent } = options
  // Measured before the read, so a pause written meanwhile is not overwritten.
  const short = await shortOfRoom(options)
  const machines = await context.machines.list(engineActor())
  const host = machines.find((machine) => machine.id === machineId)
  if (!host) {
    return { host, machines }
  }
  const blockedReason = activeUsagePause(host.blockedReason, context.clock.now()) ?? short
  const seenAt = host.lastSeenAt ? Date.parse(host.lastSeenAt) : 0
  const fresh = context.clock.now().getTime() - seenAt < CLAIM_HEARTBEAT_MS
  const capSame = maxConcurrent === undefined || maxConcurrent === host.maxConcurrent
  if (fresh && blockedReason === host.blockedReason && capSame) {
    return { host, machines }
  }
  await context.machines.seen(engineActor(host), host.id, {
    secretNames,
    blockedReason,
    maxConcurrent
  })
  const refreshed = await context.machines.list(engineActor())
  return { host: refreshed.find((machine) => machine.id === host.id), machines: refreshed }
}
