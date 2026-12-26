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

type Lane = { pending: { settled: Promise<unknown>; overdue: boolean } | null }

// A hung network provider pins one native thread, so each lane's lookups run one at a time.
const connectionLane: Lane = { pending: null }
// Its own lane: a dead network drive found by a sweep must not block a rewind on a local disk.
const targetLane: Lane = { pending: null }

export function isWindowsDriveLookupHanging(): boolean {
  return connectionLane.pending?.overdue === true
}

/** One answer per letter, within `timeoutMs`; waits for a lookup in flight unless that one hangs. */
export async function readWindowsDriveConnections(
  letters: readonly string[],
  timeoutMs = TIMEOUT_MS
): Promise<ReadonlyMap<string, WindowsDriveConnection>> {
  if (letters.length === 0) {
    return new Map()
  }
  const found = await askWindows(connectionLane, letters, timeoutMs)
  return new Map(
    letters.map((letter, index) => [
      letter,
      typeof found === 'string' ? found : connectionOf(found[index])
    ])
  )
}

/** The share or local folder the letter leads to (its own `D:` for a disk); null when Windows can't say. */
export async function readWindowsDriveTarget(letter: string): Promise<string | null> {
  const found = await askWindows(targetLane, [letter], TIMEOUT_MS)
  return typeof found === 'string' ? null : found[0] || null
}

async function askWindows(
  lane: Lane,
  letters: readonly string[],
  timeoutMs: number
): Promise<(string | null)[] | 'unavailable' | 'unanswered'> {
  const loaded = await loadWindowsSecurityAsync()
  if ('error' in loaded || !loaded.addon.hasNativeExport('driveConnectionsAsync')) {
    return 'unavailable'
  }
  const deadline = performance.now() + timeoutMs
  while (lane.pending) {
    const { pending } = lane
    // Before attaching to it: a hung lookup would keep every caller's callback.
    if (pending.overdue) {
      return 'unanswered'
    }
    const settled = pending.settled.then(() => true)
    if (!(await withTimeout(settled, deadline - performance.now(), false))) {
      return 'unanswered'
    }
  }
  const lookup = loaded.addon.driveConnectionsAsync(letters.join('')).catch((error: unknown) => {
    console.warn('[wsl] Windows could not name the network drives:', error)
    return null
  })
  const entry = { settled: lookup.finally(() => (lane.pending = null)), overdue: false }
  lane.pending = entry
  const found = await withTimeout(lookup, deadline - performance.now(), null)
  if (!found) {
    entry.overdue = true
    return 'unanswered'
  }
  return found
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
