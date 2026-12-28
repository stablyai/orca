import type { FetchedServerWorkspaces, ServerWorkspaces } from './server-workspaces'
import type { Worktree } from '../workspace-list/workspace-list-types'

// Server projects this phone removed, each with the removal's sequence number. Rows held from a
// failed read, a desktop's held answer, or an answer to a read sent before the removal, must not bring them back.
// A settled removal stays recorded so a late answer to an older read is still filtered.
const removals = new Map<string, { removedAt: number; settled: boolean }>()
let sequence = 0

const removalKey = (hostId: string, repoId: string): string => `${hostId}\n${repoId}`
const removalOf = (row: Worktree) =>
  row.hostId === undefined ? undefined : removals.get(removalKey(row.hostId, row.repoId))
// Rows captured before a removal stay stale even after a newer read settles it.
const isHeldRemoved = (row: Worktree, readMark: number): boolean => {
  const removal = removalOf(row)
  return removal !== undefined && (!removal.settled || removal.removedAt > readMark)
}

export function recordServerProjectRemoval(hostId: string, repoId: string): void {
  removals.set(removalKey(hostId, repoId), { removedAt: ++sequence, settled: false })
}

/** Taken when a server read starts; its answers settle only removals made before then. */
export function serverReadMark(): number {
  return sequence
}

/** An answer to a read started after a removal settles it only once it lists none of the project's
 *  rows: the desktop may answer with rows it held from before the removal. */
export function settleServerProjectRemovals(
  fetched: FetchedServerWorkspaces,
  readMark: number
): FetchedServerWorkspaces {
  if (removals.size === 0) {
    return fetched
  }
  fetched.hosts.forEach((host, index) => {
    const rows = fetched.rows[index]
    if (!rows) {
      return
    }
    for (const [key, removal] of removals) {
      if (
        removal.removedAt <= readMark &&
        key.startsWith(`${host.hostId}\n`) &&
        !rows.some((row) => removalOf(row) === removal)
      ) {
        removal.settled = true
      }
    }
  })
  const held = (row: Worktree): boolean => isHeldRemoved(row, readMark)
  return { ...fetched, rows: fetched.rows.map((rows) => rows && rows.filter((row) => !held(row))) }
}

/** `readMark` is the mark of the read that captured these rows; omitted, they are current. */
export function withoutRemovedServerProjects(
  workspaces: ServerWorkspaces,
  readMark = sequence
): ServerWorkspaces {
  const held = (row: Worktree): boolean => isHeldRemoved(row, readMark)
  if (removals.size === 0 || !workspaces.worktrees.some(held)) {
    return workspaces
  }
  return { ...workspaces, worktrees: workspaces.worktrees.filter((row) => !held(row)) }
}
