import type { DescendantTreeVerdict } from '../pty/process-retirement/pty-descendant-exit-verification'
import {
  childrenByParent,
  descendants
} from '../../shared/process-observation/tables/process-tree-walk'
import {
  readWindowsProcessCreationTime,
  readWindowsProcessIdentityTableFresh,
  type WindowsProcessIdentityRow
} from './windows-process-table'

/** A process told apart from later holders of its pid by its creation time. */
export type WindowsProcessIdentity = { pid: number; born: number }

export type WindowsProcessTreeSnapshot = {
  root: WindowsProcessIdentity
  members: readonly WindowsProcessIdentity[]
}

/**
 * The root's descendants by parent pid. Windows keeps a dead parent's pid on its children, so a
 * child born before its listed parent belongs to an earlier holder of that pid. Null when the
 * root's pid now names another process. A child whose creation time is unknown is left out, or
 * when `strict` (it may be the root's) makes the whole result null.
 */
export function windowsProcessDescendants(
  rows: readonly WindowsProcessIdentityRow[],
  root: WindowsProcessIdentity,
  strict: boolean
): WindowsProcessIdentity[] | null {
  const born = new Map(rows.map((row) => [row.pid, row.creationTimeMs] as const))
  if (born.has(root.pid) && born.get(root.pid) !== root.born) {
    return null
  }
  const found: WindowsProcessIdentity[] = []
  let unknownChild = false
  const children = childrenByParent(rows.map((row) => [row.pid, row.ppid] as const))
  descendants(children, root.pid, (pid, parent) => {
    const childBorn = born.get(pid)
    const parentBorn = parent === root.pid ? root.born : born.get(parent)
    unknownChild ||= childBorn === undefined
    if (childBorn === undefined || parentBorn === undefined || childBorn < parentBorn) {
      return false
    }
    found.push({ pid, born: childBorn })
    return true
  })
  return strict && unknownChild ? null : found
}

/** Call while the root's handle is held, so its pid is still its own. Null when unreadable. */
export async function snapshotWindowsProcessTree(
  rootPid: number
): Promise<WindowsProcessTreeSnapshot | null> {
  const rootBorn = readWindowsProcessCreationTime(rootPid)
  if (rootBorn === null) {
    return null
  }
  const root = { pid: rootPid, born: rootBorn }
  const rows = await readWindowsProcessIdentityTableFresh().catch(() => null)
  const members = rows && windowsProcessDescendants(rows, root, true)
  return members ? { root, members } : null
}

/** Ends each member still running as itself, as taskkill /T would; the verify sees its later children. */
export function terminateWindowsProcessTreeMembers(snapshot: WindowsProcessTreeSnapshot): void {
  for (const { pid, born } of snapshot.members) {
    if (readWindowsProcessCreationTime(pid) !== born) {
      continue
    }
    try {
      // TerminateProcess on Windows.
      process.kill(pid)
    } catch {
      // Already gone or denied; the verify reports whatever still runs.
    }
  }
}

/**
 * 'exited' once no member runs (its pid is gone or names a later process) and nothing runs that
 * the root or a member started. The root's own exit is the caller's to prove, unless `withRoot`
 * checks it too. Like taskkill /T, it cannot see a process whose parent was already gone when the
 * snapshot was taken, nor one started after it by a non-member whose own parent has since exited.
 */
export async function verifyWindowsProcessTreeGone(
  snapshot: WindowsProcessTreeSnapshot,
  withRoot = false
): Promise<DescendantTreeVerdict> {
  const rows = await readWindowsProcessIdentityTableFresh().catch(() => null)
  if (!rows) {
    return 'unverifiable'
  }
  const tree = new Map([snapshot.root, ...snapshot.members].map((m) => [m.pid, m.born] as const))
  const listed = new Map(rows.map((row) => [row.pid, row.creationTimeMs] as const))
  let verdict: DescendantTreeVerdict = 'exited'
  for (const { pid, ppid, creationTimeMs: born } of rows) {
    const memberBorn = pid === snapshot.root.pid && !withRoot ? undefined : tree.get(pid)
    const parentBorn = tree.get(ppid)
    if (memberBorn === undefined && parentBorn === undefined) {
      continue
    }
    if (born === undefined) {
      // It may be a member or a member's child; nothing here can prove it is not.
      verdict = 'unverifiable'
      continue
    }
    if (born === memberBorn) {
      return 'live'
    }
    // A child of a tree process, unless it is older than it or a later holder of its pid started it.
    const holderBorn = listed.get(ppid)
    const reusedBefore = holderBorn !== undefined && holderBorn !== parentBorn && born >= holderBorn
    if (parentBorn !== undefined && born >= parentBorn && !reusedBefore) {
      return 'live'
    }
  }
  return verdict
}
