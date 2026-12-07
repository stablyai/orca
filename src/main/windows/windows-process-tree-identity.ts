import type { DescendantTreeVerdict } from '../pty/process-retirement/pty-descendant-exit-verification'
import { waitForProcessExitUntil } from '../provider-process/provider-process-exit-deadline'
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

const readIdentityTable = (): Promise<WindowsProcessIdentityRow[] | null> =>
  readWindowsProcessIdentityTableFresh().catch(() => null)

/** Call while the root's handle is held, so its pid is still its own. Null when unreadable. */
export async function snapshotWindowsProcessTree(
  rootPid: number
): Promise<WindowsProcessTreeSnapshot | null> {
  const rootBorn = readWindowsProcessCreationTime(rootPid)
  if (rootBorn === null) {
    return null
  }
  const root = { pid: rootPid, born: rootBorn }
  const rows = await readIdentityTable()
  const members = rows && windowsProcessDescendants(rows, root, true)
  return members ? { root, members } : null
}

/** Ends each member still running as itself, as taskkill /T would; returns true if any TerminateProcess succeeded. */
export function terminateWindowsProcessTreeMembers(snapshot: WindowsProcessTreeSnapshot): boolean {
  let terminatedAny = false
  for (const { pid, born } of snapshot.members) {
    if (readWindowsProcessCreationTime(pid) !== born) {
      continue
    }
    try {
      // TerminateProcess on Windows.
      process.kill(pid)
      terminatedAny = true
    } catch {
      // Already gone or denied; the verify reports whatever still runs.
    }
  }
  return terminatedAny
}

/** Adds live descendants of tree processes still running as themselves (their pids cannot be reused yet). */
function expandLiveWindowsProcessTreeMembers(
  snapshot: WindowsProcessTreeSnapshot,
  rows: readonly WindowsProcessIdentityRow[]
): WindowsProcessTreeSnapshot {
  const listed = new Map(rows.map((row) => [row.pid, row.creationTimeMs] as const))
  const known = new Set([snapshot.root, ...snapshot.members].map((m) => `${m.pid}:${m.born}`))
  const children = childrenByParent(rows.map((row) => [row.pid, row.ppid] as const))
  const added: WindowsProcessIdentity[] = []
  for (const member of [snapshot.root, ...snapshot.members]) {
    if (listed.get(member.pid) !== member.born) {
      continue
    }
    descendants(children, member.pid, (pid, parent) => {
      const childBorn = listed.get(pid)
      const parentBorn = listed.get(parent)
      if (childBorn === undefined || parentBorn === undefined || childBorn < parentBorn) {
        return false
      }
      const key = `${pid}:${childBorn}`
      if (!known.has(key)) {
        known.add(key)
        added.push({ pid, born: childBorn })
      }
      return true
    })
  }
  return added.length > 0
    ? { root: snapshot.root, members: [...snapshot.members, ...added] }
    : snapshot
}

const WINDOWS_TERMINATED_VERIFY_DELAY_MS = 50

async function terminateAndVerifyWindowsProcessTree(input: {
  snapshot: WindowsProcessTreeSnapshot
  terminateJob?: () => boolean
  waitRootExit: () => Promise<void>
  rootExited: () => boolean
  forcedExitMs: number
}): Promise<{ verdict: DescendantTreeVerdict; snapshot: WindowsProcessTreeSnapshot }> {
  let snapshot = input.snapshot
  // Capture children of still-live members (including in-job ones) before terminating the job or parents.
  const preKillRows = await readIdentityTable()
  if (preKillRows) {
    snapshot = expandLiveWindowsProcessTreeMembers(snapshot, preKillRows)
  }
  let terminatedAny = input.terminateJob?.() === true
  terminatedAny = terminateWindowsProcessTreeMembers(snapshot) || terminatedAny
  // Node reports a just-terminated root's exit asynchronously.
  await input.waitRootExit()
  if (!input.rootExited()) {
    return { verdict: 'unverifiable', snapshot }
  }
  let rows = await readIdentityTable()
  if (!rows) {
    return { verdict: 'unverifiable', snapshot }
  }
  let verdict = verdictForWindowsProcessTreeRows(snapshot, rows)
  // TerminateJobObject and TerminateProcess are asynchronous; wait briefly for killed processes to leave the table.
  const deadline = performance.now() + input.forcedExitMs
  while (verdict === 'live') {
    const beforeCount = snapshot.members.length
    const expanded = expandLiveWindowsProcessTreeMembers(snapshot, rows)
    if (expanded.members.length > beforeCount) {
      snapshot = expanded
      terminatedAny = terminateWindowsProcessTreeMembers(snapshot) || terminatedAny
    }
    if (!terminatedAny) {
      break
    }
    const remaining = deadline - performance.now()
    if (remaining <= 0) {
      break
    }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, Math.min(WINDOWS_TERMINATED_VERIFY_DELAY_MS, remaining))
      timer.unref?.()
    })
    rows = await readIdentityTable()
    if (!rows) {
      return { verdict: 'unverifiable', snapshot }
    }
    verdict = verdictForWindowsProcessTreeRows(snapshot, rows)
  }
  return { verdict, snapshot }
}

export function createWindowsProcessTreeJudge(input: {
  rootExit?: Promise<void>
  forcedExitMs: number
  exited: () => boolean
  terminateTree: (rootPid: number) => Promise<boolean>
  terminateRoot: () => void
  terminateJob?: () => boolean
  onKillDelivered: () => void
}): {
  judge: (rootPid: number) => Promise<DescendantTreeVerdict>
  readonly hasTree: boolean
} {
  // undefined until the first forced reap reads it; null when that read could not prove the tree.
  let tree: WindowsProcessTreeSnapshot | null | undefined

  const verifySnapshot = async (): Promise<DescendantTreeVerdict> => {
    const { rootExit } = input
    if (!tree || !rootExit) {
      input.terminateJob?.()
      return 'unverifiable'
    }
    const result = await terminateAndVerifyWindowsProcessTree({
      snapshot: tree,
      terminateJob: input.terminateJob,
      waitRootExit: () => waitForProcessExitUntil(rootExit, input.forcedExitMs),
      rootExited: input.exited,
      forcedExitMs: input.forcedExitMs
    })
    tree = result.snapshot
    return result.verdict
  }

  return {
    get hasTree() {
      return Boolean(tree)
    },
    async judge(rootPid) {
      // The root's pid left with it, so only a snapshot taken while it lived still reaches its tree.
      if (input.exited()) {
        return verifySnapshot()
      }
      if (input.rootExit && tree === undefined) {
        // Only before any kill: one would orphan a member's children out of a later snapshot.
        tree = await snapshotWindowsProcessTree(rootPid)
        if (input.exited()) {
          return verifySnapshot()
        }
      }
      const terminated = await input.terminateTree(rootPid).catch(() => false)
      if (terminated) {
        input.onKillDelivered()
      }
      try {
        input.terminateRoot()
      } catch {
        // Exact-root cleanup cannot retract successful tree termination.
      }
      // Only taskkill's clean exit reports the whole tree terminated; otherwise a retry after the
      // root's exit checks the snapshot.
      return terminated ? 'exited' : verifySnapshot()
    }
  }
}

function indexBornsByPid(identities: readonly WindowsProcessIdentity[]): Map<number, number[]> {
  const byPid = new Map<number, number[]>()
  for (const { pid, born } of identities) {
    const borns = byPid.get(pid)
    if (borns) {
      if (!borns.includes(born)) {
        borns.push(born)
      }
    } else {
      byPid.set(pid, [born])
    }
  }
  return byPid
}

/**
 * 'exited' once no member runs (its pid is gone or names a later process) and nothing runs that
 * the root or a member started. The root's own exit is the caller's to prove, unless `withRoot`
 * checks it too. Like taskkill /T, it cannot see a process whose parent was already gone when the
 * snapshot was taken, nor one started after it by a non-member whose own parent has since exited.
 */
export function verdictForWindowsProcessTreeRows(
  snapshot: WindowsProcessTreeSnapshot,
  rows: readonly WindowsProcessIdentityRow[],
  withRoot = false
): DescendantTreeVerdict {
  const parentBorns = indexBornsByPid([snapshot.root, ...snapshot.members])
  const memberBorns = withRoot ? parentBorns : indexBornsByPid(snapshot.members)
  const listed = new Map(rows.map((row) => [row.pid, row.creationTimeMs] as const))
  let verdict: DescendantTreeVerdict = 'exited'
  for (const { pid, ppid, creationTimeMs: born } of rows) {
    const pidBorns = memberBorns.get(pid)
    const ppidBorns = parentBorns.get(ppid)
    if (pidBorns === undefined && ppidBorns === undefined) {
      continue
    }
    if (born === undefined) {
      // It may be a member or a member's child; nothing here can prove it is not.
      verdict = 'unverifiable'
      continue
    }
    if (pidBorns?.includes(born)) {
      return 'live'
    }
    // A child of a tree process, unless it is older than it or a later holder of its pid started it.
    const holderBorn = listed.get(ppid)
    if (
      ppidBorns?.some(
        (parentBorn) =>
          born >= parentBorn &&
          !(holderBorn !== undefined && holderBorn !== parentBorn && born >= holderBorn)
      )
    ) {
      return 'live'
    }
  }
  return verdict
}

export async function verifyWindowsProcessTreeGone(
  snapshot: WindowsProcessTreeSnapshot,
  withRoot = false
): Promise<DescendantTreeVerdict> {
  const rows = await readIdentityTable()
  return rows ? verdictForWindowsProcessTreeRows(snapshot, rows, withRoot) : 'unverifiable'
}
