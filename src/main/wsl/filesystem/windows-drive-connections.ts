/** What this logon has at a drive letter, asked of Windows without opening the drive. */
import { withTimeout } from '../../../shared/concurrency/promise-timeout-fallback'
import { loadWindowsSecurityAsync } from '../../../shared/secure-storage/windows-security-addon'

const TIMEOUT_MS = 2_000

/**
 * `local`: a disk or folder of this computer. `absent`: this logon has nothing at the letter.
 * `unnamed`: Windows can't name what is there. `unanswered`: it didn't say in time; ask again.
 * `unavailable`: Orca can't ask it at all in this session.
 */
export type WindowsDriveConnection =
  | { share: string }
  | 'local'
  | 'absent'
  | 'unnamed'
  | 'unanswered'
  | 'unavailable'

// A hung network provider pins one native thread, so lookups run one at a time.
let pending: { settled: Promise<unknown>; overdue: boolean } | null = null

export function isWindowsDriveLookupHanging(): boolean {
  return pending?.overdue === true
}

/** One answer per letter, within `timeoutMs`; waits for a lookup in flight unless that one hangs. */
export async function readWindowsDriveConnections(
  letters: readonly string[],
  timeoutMs = TIMEOUT_MS
): Promise<ReadonlyMap<string, WindowsDriveConnection>> {
  const all = (connection: WindowsDriveConnection): ReadonlyMap<string, WindowsDriveConnection> =>
    new Map(letters.map((letter) => [letter, connection]))
  if (letters.length === 0) {
    return new Map()
  }
  const loaded = await loadWindowsSecurityAsync()
  if ('error' in loaded || !loaded.addon.hasNativeExport('driveConnectionsAsync')) {
    return all('unavailable')
  }
  const deadline = performance.now() + timeoutMs
  while (pending) {
    const settled = pending.settled.then(() => true)
    if (pending.overdue || !(await withTimeout(settled, deadline - performance.now(), false))) {
      return all('unanswered')
    }
  }
  const lookup = loaded.addon.driveConnectionsAsync(letters.join('')).catch((error: unknown) => {
    console.warn('[wsl] Windows could not name the network drives:', error)
    return null
  })
  const entry = { settled: lookup.finally(() => (pending = null)), overdue: false }
  pending = entry
  const found = await withTimeout(lookup, deadline - performance.now(), null)
  if (!found) {
    entry.overdue = true
    return all('unanswered')
  }
  return new Map(letters.map((letter, index) => [letter, connectionOf(found[index])]))
}

function connectionOf(answer: string | null | undefined): WindowsDriveConnection {
  if (answer === '') {
    return 'absent'
  }
  const target = answer?.replace(/\\+$/, '')
  if (!target) {
    return 'unnamed'
  }
  return target.startsWith('\\\\') ? { share: target } : 'local'
}
