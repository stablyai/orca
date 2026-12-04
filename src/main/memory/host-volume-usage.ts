import path from 'node:path'
import type { HostResourcesVolume } from '../../shared/host-resources'

export type HostResourceVolumePath = {
  role: 'home' | 'workspace'
  path: string
}

export type HostVolumeMeasurement = {
  role: 'home' | 'workspace'
  dev: number
  root: string
  usedBytes: number
  freeBytes: number
  totalBytes: number
}

export type HostVolumeReaders = {
  stat: (file: string) => Promise<{ dev: number | bigint }>
  statfs: (file: string) => Promise<{
    blocks: number | bigint
    bsize: number | bigint
    bavail: number | bigint
    bfree: number | bigint
  }>
}

type VolumeGroup = {
  hasHome: boolean
  hasWorkspace: boolean
  firstIndex: number
  usedBytes: number
  freeBytes: number
  totalBytes: number
}

export function dedupeHostVolumes(
  entries: readonly HostVolumeMeasurement[]
): HostResourcesVolume[] {
  const comparable = entries.filter(isSafeMeasurement)
  const groups = new Map<string, VolumeGroup>()
  for (const [index, entry] of comparable.entries()) {
    const key = entry.dev === 0 ? `root:${entry.root}` : `dev:${entry.dev}`
    const existing = groups.get(key)
    if (!existing) {
      groups.set(key, {
        hasHome: entry.role === 'home',
        hasWorkspace: entry.role === 'workspace',
        firstIndex: index,
        usedBytes: entry.usedBytes,
        freeBytes: entry.freeBytes,
        totalBytes: entry.totalBytes
      })
      continue
    }
    existing.hasHome ||= entry.role === 'home'
    existing.hasWorkspace ||= entry.role === 'workspace'
  }

  return [...groups.values()]
    .sort((left, right) => {
      const leftWorkspace = mergedRole(left) === 'workspace'
      const rightWorkspace = mergedRole(right) === 'workspace'
      const rank = Number(leftWorkspace) - Number(rightWorkspace)
      return rank === 0 ? left.firstIndex - right.firstIndex : rank
    })
    .map((group) => ({
      role: mergedRole(group),
      usedBytes: group.usedBytes,
      freeBytes: group.freeBytes,
      totalBytes: group.totalBytes,
      usedPercent: usedPercent(group.usedBytes, group.totalBytes)
    }))
}

/** A stalled network mount must not hold up CPU and memory on the same snapshot. */
const VOLUME_READ_BUDGET_MS = 1_500

type VolumeSample = {
  dev: number
  root: string
  usedBytes: number
  freeBytes: number
  totalBytes: number
}

// The deadline stops waiting. The syscall does not, so a later poll joins that read instead of starting another.
const volumeReadsInFlight = new Map<string, Promise<VolumeSample | null>>()

export async function readHostVolumes(
  volumePaths: readonly HostResourceVolumePath[],
  readers: HostVolumeReaders,
  budgetMs = VOLUME_READ_BUDGET_MS
): Promise<HostResourcesVolume[]> {
  const measurements = await Promise.all(
    volumePaths.map((entry) => measureVolume(entry, readers, budgetMs))
  )
  return dedupeHostVolumes(measurements.filter((entry) => entry !== null))
}

function withDeadline<T>(work: Promise<T>, budgetMs: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('volume-read-timeout')), budgetMs)
    work.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error: unknown) => {
        clearTimeout(timer)
        reject(error instanceof Error ? error : new Error('volume-read-failed'))
      }
    )
  })
}

function measureVolume(
  entry: HostResourceVolumePath,
  readers: HostVolumeReaders,
  budgetMs: number
): Promise<HostVolumeMeasurement | null> {
  const current = volumeReadsInFlight.get(entry.path)
  const work = current ?? readVolume(entry.path, readers)
  if (!current) {
    volumeReadsInFlight.set(entry.path, work)
    void work.finally(() => {
      if (volumeReadsInFlight.get(entry.path) === work) {
        volumeReadsInFlight.delete(entry.path)
      }
    })
  }
  return settleWithin(work, budgetMs).then((sample) =>
    sample === null ? null : { role: entry.role, ...sample }
  )
}

function settleWithin(
  work: Promise<VolumeSample | null>,
  budgetMs: number
): Promise<VolumeSample | null> {
  return withDeadline(work, budgetMs).catch(() => null)
}

async function readVolume(file: string, readers: HostVolumeReaders): Promise<VolumeSample | null> {
  try {
    const [fileStat, space] = await Promise.all([readers.stat(file), readers.statfs(file)])
    const totalBytes = scaleBytes(space.blocks, space.bsize)
    // bavail is what an unprivileged caller can use. Reserved blocks count as used.
    const freeBytes = scaleBytes(space.bavail, space.bsize)
    const dev = deviceId(fileStat.dev)
    if (totalBytes === null || freeBytes === null || dev === null) {
      return null
    }
    return {
      dev,
      root: path.parse(file).root,
      usedBytes: Math.max(0, totalBytes - freeBytes),
      freeBytes,
      totalBytes
    }
  } catch {
    return null
  }
}

function mergedRole(group: VolumeGroup): HostResourcesVolume['role'] {
  if (group.hasHome && group.hasWorkspace) {
    return 'home-and-workspace'
  }
  return group.hasHome ? 'home' : 'workspace'
}

function isSafeMeasurement(entry: HostVolumeMeasurement): boolean {
  return isSafeByte(entry.usedBytes) && isSafeByte(entry.freeBytes) && isSafeByte(entry.totalBytes)
}

function scaleBytes(count: number | bigint, size: number | bigint): number | null {
  const blocks = Number(count)
  const bsize = Number(size)
  if (!Number.isSafeInteger(blocks) || !Number.isSafeInteger(bsize) || blocks < 0 || bsize < 0) {
    return null
  }
  const bytes = blocks * bsize
  return Number.isSafeInteger(bytes) ? bytes : null
}

function deviceId(dev: number | bigint): number | null {
  const value = Number(dev)
  return Number.isSafeInteger(value) && value >= 0 ? value : null
}

function usedPercent(usedBytes: number, totalBytes: number): number {
  if (totalBytes <= 0) {
    return 0
  }
  return clampPercent((usedBytes / totalBytes) * 100)
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) {
    return 0
  }
  return Math.round(Math.min(100, Math.max(0, value)) * 10) / 10
}

function isSafeByte(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0
}
