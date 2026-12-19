import { access, readFile, statfs } from 'node:fs/promises'
import { availableParallelism, freemem, homedir, loadavg, totalmem } from 'node:os'
import { dirname, join } from 'node:path'
import type { HostResources } from '../../../shared/orchestration/hosts/host-resources-contract'

const MIB = 1024 * 1024

/** The memory this process may use: a cgroup limit (a pod, a container) when below the machine's. */
function ramTotalBytes(): number {
  const machine = totalmem()
  const limit = typeof process.constrainedMemory === 'function' ? process.constrainedMemory() : 0
  return limit > 0 && limit < machine ? limit : machine
}

function ramAvailableBytes(total: number): number {
  // availableMemory is cgroup-aware (Node >= 22); freemem is the machine's MemAvailable.
  const available =
    typeof process.availableMemory === 'function' ? process.availableMemory() : freemem()
  return Math.min(available, total)
}

/** CPUs a cgroup v2 quota allows (a pod's CPU limit), or null where none is set or readable. */
async function cgroupCpuLimit(): Promise<number | null> {
  if (process.platform !== 'linux') {
    return null
  }
  const text = await readFile('/sys/fs/cgroup/cpu.max', 'utf8').catch(() => null)
  const [quota, period] = text?.trim().split(/\s+/) ?? []
  const cpus = Number(quota) / Number(period)
  return quota !== 'max' && Number.isFinite(cpus) && cpus > 0 ? cpus : null
}

export type VolumeSpaceMib = { freeMib: number; totalMib: number }

/** Free and total disk where worktrees will go: the folder, or its nearest existing parent before it is made. */
export async function readVolumeSpaceMib(path: string): Promise<VolumeSpaceMib | null> {
  for (let at = path; ; at = dirname(at)) {
    try {
      const stats = await statfs(at)
      return {
        freeMib: Math.floor((stats.bavail * stats.bsize) / MIB),
        totalMib: Math.floor((stats.blocks * stats.bsize) / MIB)
      }
    } catch (error) {
      const missing = error instanceof Error && 'code' in error && error.code === 'ENOENT'
      if (!missing || dirname(at) === at) {
        return null
      }
    }
  }
}

/** pnpm's default content-store locations per platform, and the ones its env vars point to. */
function pnpmStoreCandidates(): string[] {
  const home = homedir()
  const env = process.env
  const candidates = [
    env.PNPM_HOME ? join(env.PNPM_HOME, 'store') : null,
    env.XDG_DATA_HOME ? join(env.XDG_DATA_HOME, 'pnpm', 'store') : null,
    process.platform === 'darwin' ? join(home, 'Library', 'pnpm', 'store') : null,
    process.platform === 'win32' && env.LOCALAPPDATA
      ? join(env.LOCALAPPDATA, 'pnpm', 'store')
      : null,
    join(home, '.local', 'share', 'pnpm', 'store'),
    join(home, '.pnpm-store')
  ]
  return candidates.filter((c): c is string => c !== null)
}

async function hasPnpmStore(): Promise<boolean> {
  const found = await Promise.all(
    pnpmStoreCandidates().map((path) =>
      access(path).then(
        () => true,
        () => false
      )
    )
  )
  return found.includes(true)
}

/**
 * What this host can give new work now (arch §8.9 inputs), read on each full status.get.
 * worktreeRoot: where this host puts worktrees; its home when unset.
 */
export async function readHostResources(worktreeRoot: string | undefined): Promise<HostResources> {
  const total = ramTotalBytes()
  const [disk, pnpmStore, cpuLimit] = await Promise.all([
    readVolumeSpaceMib(worktreeRoot || homedir()),
    hasPnpmStore(),
    cgroupCpuLimit()
  ])
  const cpus = availableParallelism()
  return {
    ramTotalMib: Math.floor(total / MIB),
    ramAvailableMib: Math.floor(ramAvailableBytes(total) / MIB),
    cpuCount: cpuLimit === null ? cpus : Math.min(cpus, Math.max(1, Math.round(cpuLimit))),
    // Windows reports [0, 0, 0]: no load average there. In a pod this is the node's load.
    load1: process.platform === 'win32' ? null : Math.round(loadavg()[0] * 100) / 100,
    diskFreeMib: disk?.freeMib ?? null,
    diskTotalMib: disk?.totalMib ?? null,
    pnpmStore
  }
}
