/** What this logon has at a drive letter, asked of Windows without opening the drive. */
import { withTimeout } from '../../../shared/concurrency/promise-timeout-fallback'
import { loadWindowsSecurityAsync } from '../../../shared/secure-storage/windows-security-addon'

const TIMEOUT_MS = 2_000

/** `absent`: nothing is connected at the letter in this logon. `unnamed`: Windows can't name it. */
export type WindowsDriveConnection = { share: string } | 'absent' | 'unnamed'

// A hung network provider pins one native thread; until it answers, no second lookup joins it.
let pending: Promise<unknown> | null = null

export function isWindowsDriveLookupHanging(): boolean {
  return pending !== null
}

/** A letter Windows didn't answer for in time is left out: the next check should ask again. */
export async function readWindowsDriveConnections(
  letters: readonly string[],
  timeoutMs = TIMEOUT_MS
): Promise<ReadonlyMap<string, WindowsDriveConnection>> {
  if (letters.length === 0 || pending) {
    return new Map()
  }
  const loaded = await loadWindowsSecurityAsync()
  if ('error' in loaded || !loaded.addon.hasNativeExport('driveConnectionsAsync')) {
    // Asking again can't help this session.
    return new Map(letters.map((letter) => [letter, 'unnamed']))
  }
  if (pending) {
    return new Map()
  }
  const lookup = loaded.addon.driveConnectionsAsync(letters.join('')).catch((error: unknown) => {
    console.warn('[wsl] Windows could not name the network drives:', error)
    return null
  })
  pending = lookup
  void lookup.finally(() => {
    pending = null
  })
  const found = await withTimeout(lookup, timeoutMs, null)
  return new Map(
    found ? letters.map((letter, index) => [letter, connectionOf(found[index])] as const) : []
  )
}

function connectionOf(share: string | null | undefined): WindowsDriveConnection {
  if (share === '') {
    return 'absent'
  }
  const trimmed = share?.replace(/\\+$/, '')
  return trimmed ? { share: trimmed } : 'unnamed'
}
