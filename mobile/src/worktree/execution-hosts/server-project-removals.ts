import type { FetchedServerWorkspaces, ServerWorkspaces } from './server-workspaces'
import type { Worktree } from '../workspace-list/workspace-list-types'

// Server projects this phone removed, each with the removal's sequence number. Rows held from a
// failed read, or an answer to a read sent before the removal, must not bring them back.
// A settled removal stays recorded so a late answer to an older read is still filtered.
const removals = new Map<string, { removedAt: number; settled: boolean }>()
let sequence = 0

const removalKey = (hostId: string, repoId: string): string => `${hostId}\n${repoId}`
const removalOf = (row: Worktree) =>
  row.hostId === undefined ? undefined : removals.get(removalKey(row.hostId, row.repoId))
const isHeldRemoved = (row: Worktree): boolean => removalOf(row)?.settled === false

export function recordServerProjectRemoval(hostId: string, repoId: string): void {
  removals.set(removalKey(hostId, repoId), { removedAt: ++sequence, settled: false })
}

/** Taken when a server read starts; its answers settle only removals made before then. */
export function serverReadMark(): number {
  return sequence
}

/** A server that answered a read started after a removal now decides its rows. */
export function settleServerProjectRemovals(
  fetched: FetchedServerWorkspaces,
  readMark: number
): FetchedServerWorkspaces {
  if (removals.size === 0) {
    return fetched
  }
  fetched.hosts.forEach((host, index) => {
    if (fetched.rows[index] === null) {
      return
    }
    for (const [key, removal] of removals) {
      if (removal.removedAt <= readMark && key.startsWith(`${host.hostId}\n`)) {
        removal.settled = true
      }
    }
  })
  const sentBeforeRemoval = (row: Worktree): boolean => (removalOf(row)?.removedAt ?? 0) > readMark
  return {
    ...fetched,
    rows: fetched.rows.map((rows) => rows && rows.filter((row) => !sentBeforeRemoval(row)))
  }
}

export function withoutRemovedServerProjects(workspaces: ServerWorkspaces): ServerWorkspaces {
  if (removals.size === 0 || !workspaces.worktrees.some(isHeldRemoved)) {
    return workspaces
  }
  return { ...workspaces, worktrees: workspaces.worktrees.filter((row) => !isHeldRemoved(row)) }
}
