// Chromium's critical thresholds on available physical memory: 400 MiB on Windows, 800 MiB on macOS
// (where available includes file-backed cache). Linux has no Chromium default; it takes Windows' figure.
const CRITICAL_AVAILABLE_KB: Partial<Record<NodeJS.Platform, number>> = {
  win32: 400 * 1024,
  darwin: 800 * 1024,
  linux: 400 * 1024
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

export function isSystemMemoryCritical(
  platform: NodeJS.Platform = process.platform,
  read: () => MemoryInfo = () => process.getSystemMemoryInfo()
): boolean {
  const threshold = CRITICAL_AVAILABLE_KB[platform]
  if (threshold === undefined) {
    return false
  }
  try {
    const kb = availablePhysicalKB(platform, read())
    return kb !== null && kb <= threshold
  } catch {
    return false
  }
}
