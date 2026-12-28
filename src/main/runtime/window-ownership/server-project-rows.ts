import {
  parseExecutionHostId,
  toRuntimeExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  projectIdentityOf,
  workspaceIdentityOf,
  type ProjectIdentity,
  type WindowClaims,
  type WindowWorkspaceRef,
  type WorkspaceIdentity
} from '#shared/window-ownership/window-claims'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '#shared/worktree/host-qualified-identity'
import { splitWorktreeId } from '#shared/worktree/id'
import type { Worktree } from '#shared/worktree/types'
import { worktreeFromPairedOwnershipRow } from './paired-server-worktree-row'
import type { WindowOwnershipService } from './window-ownership'
import type { WindowMembershipInput } from './window-ownership-ports'

/** A server's layouts changed: a window that holds one of its projects takes up new workspaces. */
export function reconcileServerProjects(
  ownership: Pick<WindowOwnershipService, 'claimsSnapshot' | 'scheduleMembershipReconcile'>,
  environmentId: string
): void {
  const hostId = toRuntimeExecutionHostId(environmentId)
  const holdsProject = ownership
    .claimsSnapshot()
    .claims.some(({ claims }) =>
      claims.some((claim) => claim.kind === 'project' && claim.hostId === hostId)
    )
  if (holdsProject) {
    ownership.scheduleMembershipReconcile()
  }
}

function claimedServerProjects(windows: readonly WindowClaims[]): Set<ProjectIdentity> {
  const projects = new Set<ProjectIdentity>()
  for (const { claims } of windows) {
    for (const claim of claims) {
      if (claim.kind === 'project' && parseExecutionHostId(claim.hostId)?.kind === 'runtime') {
        projects.add(projectIdentityOf(claim.hostId, claim.repoId))
      }
    }
  }
  return projects
}

/** The catalog's rows, plus a row for each workspace of a claimed server project that it lacks. */
export function withServerProjectRows(
  windows: readonly WindowClaims[],
  catalog: WindowMembershipInput,
  applied: ReadonlyMap<WorkspaceIdentity, string>
): { rows: Iterable<Worktree>; removed?: ReadonlySet<WorkspaceIdentity> } {
  const claimed = claimedServerProjects(windows)
  if (claimed.size === 0) {
    return { rows: catalog.rows }
  }
  const rows = [...catalog.rows]
  const seen = new Set(rows.map((row) => workspaceIdentityOf(row.hostId ?? 'local', row.id)))
  let removed: Set<WorkspaceIdentity> | undefined
  const add = ({ hostId, workspaceKey }: WindowWorkspaceRef, remembered = false): void => {
    const identity = workspaceIdentityOf(hostId, workspaceKey)
    const ids = splitWorktreeId(workspaceKey)
    if (!ids || seen.has(identity) || !claimed.has(projectIdentityOf(hostId, ids.repoId))) {
      return
    }
    if (remembered && catalog.isListed?.(identity)) {
      removed ??= new Set()
      removed.add(identity)
      return
    }
    seen.add(identity)
    rows.push(
      worktreeFromPairedOwnershipRow(hostId, {
        worktreeId: workspaceKey,
        repoId: ids.repoId,
        path: ids.worktreePath,
        branch: '',
        displayName: ''
      })
    )
  }
  for (const ref of catalog.listServerWorkspaces?.() ?? []) {
    add(ref)
  }
  // A layout can be newer than the list. Only fall back to memory until the server lists in full.
  for (const identity of applied.keys()) {
    const hostId = getExecutionHostIdFromWorktreeHostIdentity(identity)
    if (hostId) {
      add({ hostId, workspaceKey: getWorktreeIdFromHostIdentity(identity) }, true)
    }
  }
  return { rows, removed }
}
