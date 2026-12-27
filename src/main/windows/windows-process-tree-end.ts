import { setImmediate as nextTurn, setTimeout as delay } from 'node:timers/promises'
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

type TableRead = Promise<WindowsProcessIdentityRow[] | null>

const startRead = (): TableRead => readWindowsProcessIdentityTableFresh().catch(() => null)

/** After a busy spell the timer can fire before a read that has long finished, so it gets one more turn. */
const settleBy = async (read: TableRead, signal: AbortSignal): TableRead =>
  (await waitForPromiseWithSignal(read, signal).catch(() => null)) ??
  Promise.race([read, nextTurn(null)])

/**
 * Ends a tree without starting a process, which would block this thread while security software scans it.
 * `taskkill` ends what is left from the root. Resolves whether the whole tree ended.
 */
export async function endWindowsProcessTree(
  rootPid: number,
  taskkill: () => Promise<boolean>
): Promise<boolean> {
  const terminate = windowsProcessTreeAddon()?.terminateProcessByIdentity
  const requestedAtMs = Date.now()
  const rootBorn = terminate ? readWindowsProcessCreationTime(rootPid) : null
  if (!terminate || rootBorn === null) {
    return taskkill()
  }
  const root = { pid: rootPid, born: rootBorn }
  const rootIsItself = (): boolean => readWindowsProcessCreationTime(rootPid) === rootBorn

  const firstRead = startRead()
  let rows = await settleBy(firstRead, AbortSignal.timeout(HANDOVER_MS))
  const handover = AbortSignal.timeout(HANDOVER_MS)
  const confirmBy = AbortSignal.timeout(CONFIRM_MS)
  if (!rows && !rootIsItself()) {
    // Only a table still leads to what the root left behind.
    rows = await settleBy(firstRead, confirmBy)
  }
  // Once the root is gone, only children started before the request are surely its own.
  const rootListed = rows?.some(({ pid }) => pid === rootPid)
  const members =
    rows && windowsProcessDescendants(rows, root, true, rootListed ? undefined : requestedAtMs)
  if (!rows || !members) {
    return rootIsItself() ? taskkill() : false
  }
  /** Ended here: the pid was surely theirs before `untilMs`, and may have been reused after `doubtMs`. */
  const ended = new Map<number, WindowsProcessIdentity & { untilMs: number; doubtMs: number }>()
  let left: WindowsProcessIdentity[] = rootListed ? [root, ...members] : members
  let proven = true
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    const parentOf = new Map(rows.map(({ pid, ppid }) => [pid, ppid]))
    // Children first. A refused process keeps its ancestors, so taskkill can still reach it from the root.
    const kept = new Set<number>()
    const refused: WindowsProcessIdentity[] = []
    left = left.toReversed().filter((target) => {
      if (!kept.has(target.pid)) {
        const untilMs = Date.now()
        if (terminate(target.pid, target.born)) {
          ended.set(target.pid, { ...target, untilMs, doubtMs: Date.now() + CLOCK_LAG_MS })
          return false
        }
        refused.push(target)
      }
      kept.add(parentOf.get(target.pid) ?? 0)
      return true
    })
    left.reverse()
    const rootEnded = !rootListed || ended.has(rootPid)
    rows = await settleBy(startRead(), rootEnded ? confirmBy : handover)
    if (!rows) {
      // Without this read, a child started meanwhile could still run.
      proven = false
      break
    }
    const listed = new Map(rows.map((row) => [row.pid, row.creationTimeMs]))
    const isListed = ({ pid, born }: WindowsProcessIdentity): boolean => listed.get(pid) === born
    // A process still listed never lost its pid. One that exited by itself may have lost it at any time.
    const parents = new Map(
      [...ended.values(), ...left.map((p) => ({ ...p, untilMs: 0, doubtMs: Infinity }))].map(
        (p) => [p.pid, isListed(p) ? { ...p, untilMs: Infinity } : p] as const
      )
    )
    left = left.filter(isListed)
    // Children started meanwhile.
    let foundLate = false
    for (const { pid, ppid, creationTimeMs: born } of rows) {
      const parent = parents.get(ppid)
      if (!parent) {
        continue
      }
      if (born === undefined) {
        proven = false
        continue
      }
      const holderBorn = listed.get(ppid)
      const ofLaterHolder =
        holderBorn !== undefined && holderBorn !== parent.born && born >= holderBorn
      if (born < parent.born || ofLaterHolder || ended.get(pid)?.born === born) {
        continue
      }
      if (born < parent.untilMs) {
        if (!left.some((known) => known.pid === pid)) {
          foundLate = true
          const late = { pid, born }
          left.push(late, ...(windowsProcessDescendants(rows, late, false) ?? []))
        }
      } else if (born <= parent.doubtMs) {
        proven = false
      }
    }
    // One recheck tells a refusal from an exit under way; taskkill should not wait longer.
    if (pass > 0 && !rootEnded && !foundLate && refused.some(isListed)) {
      break
    }
    if ([...refused, ...ended.values()].some(isListed)) {
      await delay(RECHECK_MS)
    } else if (left.length === 0) {
      break
    }
  }
  if (left.length > 0) {
    // taskkill walks from the root, so it can miss a child whose parent was ended here, even one still listed.
    const intact = rows?.filter((row) => ended.get(row.pid)?.born !== row.creationTimeMs)
    const reachable = new Set(
      (intact && windowsProcessDescendants(intact, root, true))?.map(({ pid }) => pid)
    )
    proven &&= left.every(({ pid }) => pid === rootPid || reachable.has(pid))
    return !ended.has(rootPid) && rootIsItself() && (await taskkill()) && proven
  }
  // As with taskkill, a root that exited by itself proves nothing about its children.
  return proven && ended.get(rootPid)?.born === rootBorn
}
