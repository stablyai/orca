import { getCachedWslDistros, hasCachedWslDistros } from '../wsl/discovery/distro-catalog'
import { readRunningWslHomeDirsUnlessStopped } from '../wsl/discovery/wsl-home-unless-stopped'

/**
 * WSL homes a background usage scan may read, using the same gate as AI Vault scans (E9): cached
 * absence of any distro short-circuits, otherwise only a freshly confirmed running list counts.
 * A failed probe yields no homes, so a stopped distro is never handed to the scanner.
 */
export async function readUsageScanWslHomeDirs(): Promise<string[]> {
  if (
    process.platform !== 'win32' ||
    (hasCachedWslDistros() && getCachedWslDistros()?.length === 0)
  ) {
    return []
  }
  try {
    return (await readRunningWslHomeDirsUnlessStopped()).homes
  } catch (error) {
    console.warn('[usage] Could not list running WSL homes:', error)
    return []
  }
}
