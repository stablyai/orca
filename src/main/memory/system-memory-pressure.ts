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

/** An unknown platform or a failed reading never counts as pressure. */
export function readSystemMemoryLevel(
  platform: NodeJS.Platform = process.platform,
  read: () => MemoryInfo = () => process.getSystemMemoryInfo()
): SystemMemoryLevel {
  const thresholds = THRESHOLDS_KB[platform]
  if (!thresholds) {
    return 'none'
  }
  try {
    const kb = availablePhysicalKB(platform, read())
    return kb === null || kb > thresholds.moderate
      ? 'none'
      : kb > thresholds.critical
        ? 'moderate'
        : 'critical'
  } catch {
    return 'none'
  }
}
