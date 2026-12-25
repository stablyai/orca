export type SystemMemoryLevel = 'none' | 'moderate' | 'critical'

// Available memory thresholds in KiB, from Chromium's threshold evaluator: Windows 1000/400 MiB,
// macOS 1200/800 MiB (that count includes file cache). Chromium's macOS default reads the kernel's pressure
// level instead, which Electron doesn't expose. Linux has no Chromium desktop default; it takes Windows'.
const THRESHOLDS_KB: Partial<Record<NodeJS.Platform, { moderate: number; critical: number }>> = {
  win32: { moderate: 1000 * 1024, critical: 400 * 1024 },
  darwin: { moderate: 1200 * 1024, critical: 800 * 1024 },
  linux: { moderate: 1000 * 1024, critical: 400 * 1024 }
}

type MemoryInfo = Partial<
  Record<'total' | 'free' | 'available' | 'fileBacked' | 'swapTotal' | 'swapFree', number>
>

function finiteNonNegative(value: number | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

/** Available physical memory in KiB, computed the way Chromium's pressure evaluators do. */
export function availablePhysicalKB(platform: NodeJS.Platform, info: MemoryInfo): number | null {
  const kb =
    platform === 'darwin'
      ? (info.free ?? Number.NaN) + (info.fileBacked ?? Number.NaN)
      : platform === 'linux'
        ? (info.available ?? Number.NaN)
        : (info.free ?? Number.NaN)
  return finiteNonNegative(kb)
}

// Windows swapTotal/swapFree are MEMORYSTATUSEX ullTotalPageFile/ullAvailPageFile (commit limit and remaining headroom).
export function windowsCommitHeadroomKB(info: MemoryInfo): number | null {
  const swapTotal = finiteNonNegative(info.swapTotal)
  const swapFree = finiteNonNegative(info.swapFree)
  if (swapTotal === null || swapTotal <= 0 || swapFree === null || swapFree > swapTotal) {
    return null
  }
  return swapFree
}

function availableMemoryKB(platform: NodeJS.Platform, info: MemoryInfo): number | null {
  const physicalKB = availablePhysicalKB(platform, info)
  if (platform !== 'win32') {
    return physicalKB
  }
  const commitKB = windowsCommitHeadroomKB(info)
  if (physicalKB === null) {
    return commitKB
  }
  // Windows OOMs when virtual commit nears the limit even with gigabytes of free physical RAM.
  return commitKB === null ? physicalKB : Math.min(physicalKB, commitKB)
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
    const kb = availableMemoryKB(platform, read())
    return kb === null || kb > thresholds.moderate
      ? 'none'
      : kb > thresholds.critical
        ? 'moderate'
        : 'critical'
  } catch {
    return 'none'
  }
}
