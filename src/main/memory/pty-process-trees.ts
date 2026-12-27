import { readExecutableNames } from './host-process-index'
import { collectSubtree, type ProcIndex, type ProcRow } from './process-index'
import type { PtyRegistration } from './pty-registry'

/** One root's live process subtree, minus processes an earlier root already claimed. */
export function claimProcessTree(
  index: ProcIndex,
  rootPid: number,
  claimed: Set<number>,
  checkStartOrder = false
): ProcRow[] {
  const rows: ProcRow[] = []
  for (const pid of collectSubtree(index, rootPid, claimed, checkStartOrder)) {
    const row = index.byPid.get(pid)
    if (!row || claimed.has(pid)) {
      continue
    }
    claimed.add(pid)
    rows.push(row)
  }
  return rows
}

/**
 * On Linux a chat CLI's parent is Orca's reaper, which adopts jobs the CLI's commands leave behind,
 * so the chat's tree starts there.
 */
export async function rootAgentTreesAtReapers<Root extends { pid: number }>(
  index: ProcIndex,
  roots: readonly Root[]
): Promise<Root[]> {
  const parentOf = (pid: number): ProcRow | undefined =>
    index.byPid.get(index.byPid.get(pid)?.ppid ?? 0)
  await readExecutableNames(roots.flatMap((root) => parentOf(root.pid) ?? []))
  return roots.map((root) => {
    const parent = parentOf(root.pid)
    return parent?.name === 'orca-provider-exec' ? { ...root, pid: parent.pid } : root
  })
}

/** Each local PTY's live process subtree; overlapping trees are attributed once, in registration order. */
export function claimPtyProcessTrees(
  index: ProcIndex,
  ptys: readonly PtyRegistration[],
  claimed = new Set<number>(),
  checkStartOrder = false
): { pty: PtyRegistration; rows: ProcRow[] }[] {
  return ptys.map((pty) => ({
    pty,
    rows: pty.pid != null ? claimProcessTree(index, pty.pid, claimed, checkStartOrder) : []
  }))
}
