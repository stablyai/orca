import { setTimeout as delay } from 'node:timers/promises'
import { waitForPromiseWithSignal } from '../../shared/concurrency/abort-signal-reason'
import type { WindowsProcessIdentity } from './windows-process-tree-identity'
import { windowsProcessDescendants } from './windows-process-tree-expansion'
import {
  readWindowsProcessCreationTime,
  readWindowsProcessIdentityTableFresh,
  windowsProcessTreeAddon,
  type WindowsProcessIdentityRow
} from './windows-process-table'

const MAX_PASSES = 5
/** A read takes a few milliseconds; taskkill takes over when the first one does not return. */
const TABLE_READ_LIMIT_MS = 250
/** A process that is already exiting refuses to be ended until it is gone. */
const REFUSED_RECHECK_MS = 25
// Date.now() can trail kernel creation times by one 15.6 ms clock tick.
const CLOCK_LAG_MS = 16

const readTable = (signal?: AbortSignal): Promise<WindowsProcessIdentityRow[] | null> =>
  waitForPromiseWithSignal(readWindowsProcessIdentityTableFresh(), signal).catch(() => null)

/**
 * Ends a tree without starting a process, which would block this thread while security software scans it.
 * Resolves whether the tree ended, or null when taskkill has to end what is left from the root.
 */
export async function endWindowsProcessTree(rootPid: number): Promise<boolean | null> {
  const terminate = windowsProcessTreeAddon()?.terminateProcessByIdentity
  const rootBorn = terminate ? readWindowsProcessCreationTime(rootPid) : null
  if (!terminate || rootBorn === null) {
    return null
  }
  const root = { pid: rootPid, born: rootBorn }
  // The pid must still be the root's when taskkill gets it.
  const leaveToTaskkill = (): null | false =>
    readWindowsProcessCreationTime(rootPid) === rootBorn ? null : false

  let rows = await readTable(AbortSignal.timeout(TABLE_READ_LIMIT_MS))
  const members = rows && windowsProcessDescendants(rows, root, true)
  if (!rows || !members) {
    return leaveToTaskkill()
  }
  const keyOf = ({ pid, born }: WindowsProcessIdentity): string => `${pid}:${born}`
  const seen = new Set<string>()
  let left: WindowsProcessIdentity[] = [root, ...members]
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    const targets = new Map(left.map((target) => [target.pid, target]))
    const parentOf = new Map(rows.map(({ pid, ppid }) => [pid, ppid]))
    left.forEach((target) => seen.add(keyOf(target)))
    // Children first. A refused process keeps its ancestors, so taskkill can still reach it from the root.
    const kept = new Set<number>()
    left = left.toReversed().filter(({ pid, born }) => {
      if (!kept.has(pid) && terminate(pid, born)) {
        return false
      }
      kept.add(parentOf.get(pid) ?? 0)
      return true
    })
    left.reverse()
    const endedAtMs = Date.now()
    rows = await readTable()
    if (!rows) {
      // Without this read, a child started meanwhile could still run.
      return left.length === 0 ? false : leaveToTaskkill()
    }
    const listed = new Map(rows.map((row) => [row.pid, row.creationTimeMs]))
    left = left.filter(({ pid, born }) => listed.get(pid) === born)
    const refused = left.length > 0
    // A target can start a child between the read and its own end; a later holder of its pid is not a target.
    for (const { pid, ppid, creationTimeMs: born } of rows) {
      const parent = targets.get(ppid)
      const holderBorn = listed.get(ppid)
      if (
        parent &&
        born !== undefined &&
        !seen.has(keyOf({ pid, born })) &&
        born >= parent.born &&
        born <= endedAtMs + CLOCK_LAG_MS &&
        (holderBorn === undefined || holderBorn === parent.born || born < holderBorn)
      ) {
        const late = { pid, born }
        left.push(late, ...(windowsProcessDescendants(rows, late, false) ?? []))
      }
    }
    if (left.length === 0) {
      return true
    }
    if (refused) {
      await delay(REFUSED_RECHECK_MS)
    }
  }
  return leaveToTaskkill()
}
