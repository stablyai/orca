import { runProcess } from '@orca/process-host'
import { readFile } from 'node:fs/promises'
import os from 'node:os'
import type { HeavyCommandPressure } from '../../shared/host-workloads/heavy-command-types'
import { collectHostMemory } from '../memory/host-memory'
import { readSystemVolumeFreeSpaceBytes } from '../filesystem/system-volume-space'
import { getSystemMemoryDetails } from '../crash-reporting/memory/system-memory-details'
import { awaitDaemonValueWithinCallerDeadline } from '../daemon/launch/daemon-request-deadline'
import { readWindowsHostMemory } from './heavy-command-windows-memory'

let diskReadInFlight: Promise<number | null> | null = null

async function boundedSystemVolumeSpace(): Promise<number | null> {
  if (diskReadInFlight === null) {
    const read = readSystemVolumeFreeSpaceBytes()
    diskReadInFlight = read
    void read.finally(() => {
      if (diskReadInFlight === read) {
        diskReadInFlight = null
      }
    })
  }
  const result = await awaitDaemonValueWithinCallerDeadline(diskReadInFlight, Date.now() + 1_500)
  return result.completed ? result.value : null
}

function nonnegative(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

function nullableBytes(value: unknown): value is number | null {
  return value === null || nonnegative(value)
}

function optionalNullableNonnegative(value: unknown): value is number | null | undefined {
  return value === undefined || value === null || nonnegative(value)
}

export function isHeavyCommandPressure(value: unknown): value is HeavyCommandPressure {
  return (
    typeof value === 'object' &&
    value !== null &&
    'totalMemoryBytes' in value &&
    nonnegative(value.totalMemoryBytes) &&
    'availableMemoryBytes' in value &&
    nullableBytes(value.availableMemoryBytes) &&
    'compressedMemoryBytes' in value &&
    nullableBytes(value.compressedMemoryBytes) &&
    'swapTotalBytes' in value &&
    nullableBytes(value.swapTotalBytes) &&
    'swapFreeBytes' in value &&
    nullableBytes(value.swapFreeBytes) &&
    'swapKind' in value &&
    (value.swapKind === 'swap' || value.swapKind === 'commit' || value.swapKind === null) &&
    (!('vmPressureLevel' in value) || optionalNullableNonnegative(value.vmPressureLevel)) &&
    'freeDiskBytes' in value &&
    nullableBytes(value.freeDiskBytes) &&
    'collectedAt' in value &&
    nonnegative(value.collectedAt)
  )
}

export function effectiveHostTotalMemoryBytes(
  hostTotalMemoryBytes: number = os.totalmem(),
  constrainedMemoryBytes: number | undefined = process.constrainedMemory?.()
): number {
  return nonnegative(constrainedMemoryBytes) &&
    constrainedMemoryBytes > 0 &&
    constrainedMemoryBytes < hostTotalMemoryBytes
    ? constrainedMemoryBytes
    : hostTotalMemoryBytes
}

export function unknownHeavyCommandPressure(): HeavyCommandPressure {
  return {
    totalMemoryBytes: effectiveHostTotalMemoryBytes(),
    availableMemoryBytes: null,
    compressedMemoryBytes: null,
    swapTotalBytes: null,
    swapFreeBytes: null,
    swapKind: null,
    vmPressureLevel: null,
    freeDiskBytes: null,
    collectedAt: 0
  }
}

export function parseDarwinCompressedMemory(stdout: string): number | null {
  const pageSize = Number(/page size of (\d+) bytes/.exec(stdout)?.[1])
  const pages = Number(/^Pages occupied by compressor:\s*(\d+)/m.exec(stdout)?.[1])
  const bytes = pageSize * pages
  return pageSize > 0 && nonnegative(bytes) ? bytes : null
}

export function parseDarwinSwapUsage(stdout: string): { total: number; free: number } | null {
  const read = (field: string): number => {
    const match = new RegExp(`\\b${field}\\s*=\\s*([\\d.]+)([KMGTP]?)`, 'i').exec(stdout)
    const power = ['', 'K', 'M', 'G', 'T', 'P'].indexOf(match?.[2]?.toUpperCase() ?? '')
    return match ? Number(match[1]) * 1024 ** power : Number.NaN
  }
  const total = read('total')
  const free = read('free')
  return nonnegative(total) && nonnegative(free) && free <= total ? { total, free } : null
}

export function parseDarwinVmPressureLevel(stdout: string): number | null {
  const trimmed = stdout.trim()
  if (!/^\d+$/.test(trimmed)) {
    return null
  }
  const level = Number(trimmed)
  return Number.isSafeInteger(level) && level >= 0 ? level : null
}

export function parseLinuxSwapUsage(meminfo: string): { total: number; free: number } | null {
  const read = (field: string): number => {
    const match = new RegExp(`^${field}:\\s*(\\d+)\\s+kB$`, 'm').exec(meminfo)
    return match ? Number(match[1]) * 1024 : Number.NaN
  }
  const total = read('SwapTotal')
  const free = read('SwapFree')
  return nonnegative(total) && nonnegative(free) && free <= total ? { total, free } : null
}

async function readProbe(program: string, args: string[]): Promise<string | null> {
  try {
    const result = await runProcess({
      program,
      args,
      env: { ...process.env, LC_ALL: 'C', LANG: 'C' },
      timeoutMs: 1_000,
      maxOutputBytes: 64 * 1024
    })
    return result.code === 0 && !result.timedOut ? result.stdout : null
  } catch {
    return null
  }
}

async function supplementalMemory(
  windowsLauncher?: string | null
): Promise<
  Pick<
    HeavyCommandPressure,
    'compressedMemoryBytes' | 'swapTotalBytes' | 'swapFreeBytes' | 'swapKind' | 'vmPressureLevel'
  >
> {
  const absent = {
    compressedMemoryBytes: null,
    swapTotalBytes: null,
    swapFreeBytes: null,
    swapKind: null,
    vmPressureLevel: null
  }
  if (process.platform === 'darwin') {
    const [vm, usage, vmPressure] = await Promise.all([
      readProbe('/usr/bin/vm_stat', []),
      readProbe('/usr/sbin/sysctl', ['-n', 'vm.swapusage']),
      readProbe('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_vm_pressure_level'])
    ])
    const swap = usage === null ? null : parseDarwinSwapUsage(usage)
    return {
      compressedMemoryBytes: vm === null ? null : parseDarwinCompressedMemory(vm),
      swapTotalBytes: swap?.total ?? null,
      swapFreeBytes: swap?.free ?? null,
      swapKind: swap === null ? null : 'swap',
      vmPressureLevel: vmPressure === null ? null : parseDarwinVmPressureLevel(vmPressure)
    }
  }
  if (process.platform === 'linux') {
    const meminfo = await readFile('/proc/meminfo', 'utf8').catch(() => null)
    const swap = meminfo === null ? null : parseLinuxSwapUsage(meminfo)
    return {
      ...absent,
      swapTotalBytes: swap?.total ?? null,
      swapFreeBytes: swap?.free ?? null,
      swapKind: swap === null ? null : 'swap'
    }
  }
  if (process.platform === 'win32') {
    const details = getSystemMemoryDetails()
    const native =
      nonnegative(details.systemMemoryCommitLimitMB) && nonnegative(details.systemMemorySwapFreeMB)
        ? null
        : await readWindowsHostMemory(windowsLauncher)
    const total = native ? native.commitTotal / 1024 ** 2 : details.systemMemoryCommitLimitMB
    const free = native ? native.commitFree / 1024 ** 2 : details.systemMemorySwapFreeMB
    return nonnegative(total) && nonnegative(free)
      ? {
          ...absent,
          swapTotalBytes: total * 1024 ** 2,
          swapFreeBytes: free * 1024 ** 2,
          swapKind: 'commit'
        }
      : absent
  }
  return absent
}

export async function collectHeavyCommandPressure(
  windowsLauncher?: string | null
): Promise<HeavyCommandPressure> {
  // Stamp when collection begins so a probe started before admission cannot satisfy a post-start check.
  const collectedAt = Date.now()
  const [memory, supplemental, freeDiskBytes] = await Promise.all([
    collectHostMemory().catch(() => null),
    supplementalMemory(windowsLauncher),
    boundedSystemVolumeSpace()
  ])
  const rawTotalMemoryBytes = memory?.totalMemory ?? os.totalmem()
  const totalMemoryBytes = effectiveHostTotalMemoryBytes(rawTotalMemoryBytes)
  let availableMemoryBytes = memory?.availableMemory ?? null
  if (totalMemoryBytes < rawTotalMemoryBytes) {
    const available = process.availableMemory?.()
    availableMemoryBytes = nonnegative(available)
      ? Math.min(availableMemoryBytes ?? available, available)
      : null
  }
  if (process.platform === 'win32' && supplemental.swapKind !== 'commit') {
    availableMemoryBytes = null
  }
  return {
    totalMemoryBytes,
    availableMemoryBytes,
    ...supplemental,
    freeDiskBytes,
    collectedAt
  }
}
