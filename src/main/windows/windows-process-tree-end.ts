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
/** A read takes a few milliseconds; past this, taskkill takes over what still runs. */
const HANDOVER_MS = 250
/** A confirming read has nothing left to hand over, but callers wait for it. */
const CONFIRM_MS = 1_000
/** Lets processes that are already exiting go. */
const RECHECK_MS = 10
// Date.now() can trail kernel creation times by one 15.6 ms clock tick.
const CLOCK_LAG_MS = 16

const readTable = (signal: AbortSignal): Promise<WindowsProcessIdentityRow[] | null> =>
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

  const handover = AbortSignal.timeout(HANDOVER_MS)
  let rows = await readTable(handover)
  const members = rows && windowsProcessDescendants(rows, root, true)
  if (!rows || !members) {
    return leaveToTaskkill()
  }
  /** Ended here, so the pid was theirs until `untilMs`. */
  const ended = new Map<number, WindowsProcessIdentity & { untilMs: number }>()
  let left: WindowsProcessIdentity[] = [root, ...members]
  let proven = true
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    const parentOf = new Map(rows.map(({ pid, ppid }) => [pid, ppid]))
    // Children first. A refused process keeps its ancestors, so taskkill can still reach it from the root.
    const kept = new Set<number>()
    const refused: WindowsProcessIdentity[] = []
    left = left.toReversed().filter((target) => {
      if (!kept.has(target.pid)) {
        if (terminate(target.pid, target.born)) {
          ended.set(target.pid, { ...target, untilMs: Date.now() + CLOCK_LAG_MS })
          return false
        }
        refused.push(target)
      }
      kept.add(parentOf.get(target.pid) ?? 0)
      return true
    })
    left.reverse()
    rows = await readTable(left.length > 0 ? handover : AbortSignal.timeout(CONFIRM_MS))
    if (!rows) {
      // Without this read, a child started meanwhile could still run.
      return left.length > 0 ? leaveToTaskkill() : false
    }
    const listed = new Map(rows.map((row) => [row.pid, row.creationTimeMs]))
    const isListed = ({ pid, born }: WindowsProcessIdentity): boolean => listed.get(pid) === born
    const parents = new Map<number, WindowsProcessIdentity & { untilMs: number | null }>([
      ...ended,
      // One that exited by itself is no safe parent: its pid may have been reused since.
      ...left.map((p) => [p.pid, { ...p, untilMs: isListed(p) ? Infinity : null }] as const)
    ])
    left = left.filter(isListed)
    // Children started meanwhile.
    for (const { pid, ppid, creationTimeMs: born } of rows) {
      const parent = parents.get(ppid)
      const holderBorn = listed.get(ppid)
      if (
        !parent ||
        born === undefined ||
        born < parent.born ||
        (holderBorn !== undefined && holderBorn !== parent.born && born >= holderBorn) ||
        ended.get(pid)?.born === born ||
        left.some((known) => known.pid === pid)
      ) {
        continue
      }
      if (parent.untilMs === null) {
        proven = false
      } else if (born <= parent.untilMs) {
        const late = { pid, born }
        left.push(late, ...(windowsProcessDescendants(rows, late, false) ?? []))
      }
    }
    if ([...refused, ...ended.values()].some(isListed)) {
      await delay(RECHECK_MS)
    } else if (left.length === 0) {
      break
    }
  }
  if (left.length > 0) {
    return leaveToTaskkill()
  }
  // As with taskkill, a root that exited by itself proves nothing about its children.
  return proven && ended.get(rootPid)?.born === rootBorn
}
