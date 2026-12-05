import os from 'node:os'

export type SystemMemoryLevel = 'none' | 'moderate' | 'critical'

// Available physical memory thresholds in KiB, from Chromium's threshold evaluator: Windows 1000/400 MiB,
// macOS 1200/800 MiB (that count includes file cache). Chromium's macOS default reads the kernel's pressure
// level instead, which Electron doesn't expose. Linux has no Chromium desktop default; it takes Windows'.
const THRESHOLDS_KB: Partial<Record<NodeJS.Platform, { moderate: number; critical: number }>> = {
  win32: { moderate: 1000 * 1024, critical: 400 * 1024 },
  darwin: { moderate: 1200 * 1024, critical: 800 * 1024 },
  linux: { moderate: 1000 * 1024, critical: 400 * 1024 }
}

type MemoryInfo = Partial<Record<'total' | 'free' | 'available' | 'fileBacked', number>>

/** Available physical memory in KiB, computed the way Chromium's pressure evaluators do. */
export function availablePhysicalKB(platform: NodeJS.Platform, info: MemoryInfo): number | null {
  const kb =
    platform === 'darwin'
      ? (info.free ?? Number.NaN) + (info.fileBacked ?? Number.NaN)
      : platform === 'linux'
        ? (info.available ?? Number.NaN)
        : (info.free ?? Number.NaN)
  return Number.isFinite(kb) && kb >= 0 ? kb : null
}

/** Electron reports free/available/fileBacked in KiB; on hosts without it (orcad) Node's freemem
 *  stands in for the reading only on Windows, where it is available memory (ullAvailPhys). On Linux
 *  and macOS os.freemem() is MemFree / free pages, not the MemAvailable / free+fileBacked quantity
 *  those thresholds assume, so those hosts report no pressure rather than a false critical that
 *  would park every resume. */
function readSystemMemoryInfo(platform: NodeJS.Platform): MemoryInfo {
  if (typeof process.getSystemMemoryInfo === 'function') {
    return process.getSystemMemoryInfo()
  }
  if (platform !== 'win32') {
    return {}
  }
  const free = Math.floor(os.freemem() / 1024)
  return { total: Math.floor(os.totalmem() / 1024), free }
}

/** An unknown platform or a failed reading never counts as pressure. */
export function readSystemMemoryLevel(
  platform: NodeJS.Platform = process.platform,
  read?: () => MemoryInfo
): SystemMemoryLevel {
  const thresholds = THRESHOLDS_KB[platform]
  if (!thresholds) {
    return 'none'
  }
  try {
    const info = read ? read() : readSystemMemoryInfo(platform)
    const kb = availablePhysicalKB(platform, info)
    return kb === null || kb > thresholds.moderate
      ? 'none'
      : kb > thresholds.critical
        ? 'moderate'
        : 'critical'
  } catch {
    return 'none'
  }
}
