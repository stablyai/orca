import type { FetchedServerWorkspaces, ServerWorkspaces } from './server-workspaces'
import type { Worktree } from '../workspace-list/workspace-list-types'

// Server projects this phone removed, each with the removal's sequence number. Rows held from a
// failed read, or an answer to a read sent before the removal, must not bring them back.
const removals = new Map<string, number>()
let sequence = 0

const removalKey = (hostId: string, repoId: string): string => `${hostId}\n${repoId}`
const isRemoved = (row: Worktree): boolean =>
  row.hostId !== undefined && removals.has(removalKey(row.hostId, row.repoId))

export function recordServerProjectRemoval(hostId: string, repoId: string): void {
  removals.set(removalKey(hostId, repoId), ++sequence)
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
    for (const [key, removedAt] of removals) {
      if (removedAt <= readMark && key.startsWith(`${host.hostId}\n`)) {
        removals.delete(key)
      }
    }
  })
  return {
    ...fetched,
    rows: fetched.rows.map((rows) => rows && rows.filter((row) => !isRemoved(row)))
  }
}

export function withoutRemovedServerProjects(workspaces: ServerWorkspaces): ServerWorkspaces {
  if (removals.size === 0 || !workspaces.worktrees.some(isRemoved)) {
    return workspaces
  }
  return { ...workspaces, worktrees: workspaces.worktrees.filter((row) => !isRemoved(row)) }
}
