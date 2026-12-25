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

const MAX_PASSES = 3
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

const settleBy = (read: TableRead, signal: AbortSignal): TableRead =>
  waitForPromiseWithSignal(read, signal).catch(() => null)

/**
 * Ends a tree without starting a process, which would block this thread while security software scans it.
 * `taskkill` ends what is left from the root. Resolves whether the whole tree ended.
 */
export async function endWindowsProcessTree(
  rootPid: number,
  taskkill: () => Promise<boolean>
): Promise<boolean> {
  const terminate = windowsProcessTreeAddon()?.terminateProcessByIdentity
  const rootBorn = terminate ? readWindowsProcessCreationTime(rootPid) : null
  if (!terminate || rootBorn === null) {
    return taskkill()
  }
  const requestedAtMs = Date.now()
  const root = { pid: rootPid, born: rootBorn }
  const rootIsItself = (): boolean => readWindowsProcessCreationTime(rootPid) === rootBorn

  const handover = AbortSignal.timeout(HANDOVER_MS)
  const confirmBy = AbortSignal.timeout(CONFIRM_MS)
  const firstRead = startRead()
  let rows = await settleBy(firstRead, handover)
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
  /** Ended here, so the pid was surely theirs until `untilMs`. */
  const ended = new Map<number, WindowsProcessIdentity & { untilMs: number }>()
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
          ended.set(target.pid, { ...target, untilMs })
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
    // `doubtMs`: until then a child may be the parent's, or that of a later holder of its pid.
    const parents = new Map([
      ...[...ended].map(([pid, p]) => [pid, { ...p, doubtMs: p.untilMs + CLOCK_LAG_MS }] as const),
      ...left.map(
        (p) => [p.pid, { ...p, untilMs: isListed(p) ? Infinity : 0, doubtMs: Infinity }] as const
      )
    ])
    left = left.filter(isListed)
    // Children started meanwhile.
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
      if (born <= parent.untilMs) {
        if (!left.some((known) => known.pid === pid)) {
          const late = { pid, born }
          left.push(late, ...(windowsProcessDescendants(rows, late, false) ?? []))
        }
      } else if (born <= parent.doubtMs) {
        proven = false
      }
    }
    if ([...refused, ...ended.values()].some(isListed)) {
      await delay(RECHECK_MS)
    } else if (left.length === 0) {
      break
    }
  }
  if (left.length > 0) {
    return !ended.has(rootPid) && rootIsItself() && (await taskkill()) && proven
  }
  // As with taskkill, a root that exited by itself proves nothing about its children.
  return proven && ended.get(rootPid)?.born === rootBorn
}
