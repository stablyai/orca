/** The share behind a network drive letter that has no saved mapping, without opening the drive. */
import { withTimeout } from '../../../shared/concurrency/promise-timeout-fallback'
import { loadWindowsSecurityAsync } from '../../../shared/secure-storage/windows-security-addon'

const TIMEOUT_MS = 2_000

// A hung network provider pins one native thread; until it answers, no second lookup joins it.
let pending: Promise<unknown> | null = null

/** Each named letter's share; a letter Windows doesn't name, or not in time, is left out. */
export async function readWindowsDriveConnections(
  letters: readonly string[],
  timeoutMs = TIMEOUT_MS
): Promise<ReadonlyMap<string, string>> {
  const shares = new Map<string, string>()
  if (letters.length === 0 || pending) {
    return shares
  }
  const loaded = await loadWindowsSecurityAsync()
  if ('error' in loaded || !loaded.addon.hasNativeExport('driveConnectionsAsync') || pending) {
    return shares
  }
  const lookup = loaded.addon.driveConnectionsAsync(letters.join('')).catch((error: unknown) => {
    console.warn('[wsl] Windows could not name the network drives:', error)
    return []
  })
  pending = lookup
  void lookup.finally(() => {
    pending = null
  })
  const found = await withTimeout(lookup, timeoutMs, [])
  letters.forEach((letter, index) => {
    const share = found[index]?.replace(/\\+$/, '')
    if (share) {
      shares.set(letter, share)
    }
  })
  return shares
}
