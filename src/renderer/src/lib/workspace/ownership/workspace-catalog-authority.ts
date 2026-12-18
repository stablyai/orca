import { onPairedWebClientHost } from '@/app-shell/platform/paired-web-client-host'
import { focusFreeRouteStateOf } from '@/lib/editor/file-operations/editor-file-operation-provenance'
import {
  selectDetectedWorktreesByRepo,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import {
  authorityKey,
  type HostAuthority,
  type HostAuthorityKey
} from '../../../../../shared/execution-host/host-authority'
import type { Worktree } from '../../../../../shared/worktree/types'
import { resolveOwner, resolveOwnerOfRoute } from './resolve-owner'
import { resolveUnstampedRecordHost } from './worktree-operation-catalog-route'
import type {
  WorktreeOperationOwnerRecord,
  WorktreeOperationRouteState
} from './worktree-operation-route'
import { resolveExactWorktreeRoute } from './worktree-owner-route'
import { findIndexedDetectedWorktrees, findIndexedWorktrees } from './worktree-runtime-owner-index'
import { worktreeOwnerMatchesHost } from './workspace-catalog-owner-index'

type AuthorityIdentity = { authorityKey: HostAuthorityKey }

export function sameWorkspaceAuthority(
  original: AuthorityIdentity | undefined,
  current: AuthorityIdentity | undefined
): boolean {
  return !!original && original.authorityKey === current?.authorityKey
}

function catalogAuthority(owner: HostAuthority) {
  const { endpoint, at } = owner
  const hosts: ExecutionHostId[] = []
  if (at !== 'local' || endpoint.kind === 'self') {
    hosts.push(at)
  }
  if (endpoint.kind === 'environment') {
    hosts.push(toRuntimeExecutionHostId(endpoint.environmentId))
  }
  return {
    authorityKey: authorityKey(owner),
    hosts,
    runtimeEnvironmentId: endpoint.kind === 'environment' ? endpoint.environmentId : null
  }
}

export type WorkspaceOwnerRow = WorktreeOperationOwnerRecord &
  Pick<Worktree, 'identity' | 'instanceId'>

export function workspaceOwnerRows(
  state: WorktreeOperationRouteState,
  id: string
): WorkspaceOwnerRow[] {
  return [
    ...findIndexedWorktrees(selectWorktreesByRepo(state), id),
    ...findIndexedDetectedWorktrees(selectDetectedWorktreesByRepo(state), id)
  ]
}

export function worktreeRowAuthority(
  state: WorktreeOperationRouteState,
  row: WorktreeOperationOwnerRecord
) {
  const exact = resolveExactWorktreeRoute(state, row)
  if (exact.kind === 'ambiguous') {
    return
  }
  const route =
    exact.kind === 'resolved'
      ? exact.route
      : { executionHostId: resolveUnstampedRecordHost(state, row), runtimeEnvironmentId: null }
  // Complete a runtime's physical destination from its repo, never from a rival same-ID row.
  const owner = resolveOwnerOfRoute(
    { repos: state.repos },
    row.id,
    onPairedWebClientHost(state, route)
  )
  return owner.kind === 'resolved' ? catalogAuthority(owner.owner) : undefined
}

// Host aliases select candidates. Only the publisher and its physical destination prove identity.
export function resolveWorkspaceAuthority(
  state: WorktreeOperationRouteState,
  workspaceId: string,
  hostId?: ExecutionHostId
) {
  let authority: ReturnType<typeof catalogAuthority> | undefined
  let repoId: string | undefined
  for (const row of workspaceOwnerRows(state, workspaceId)) {
    const next = worktreeRowAuthority(state, row)
    if (hostId && !worktreeOwnerMatchesHost(row, hostId)) {
      // A server repo's connection ID is not a desktop SSH alias for a runtime-stamped row.
      if (
        !next?.hosts.includes(hostId) ||
        (hostId.startsWith('ssh:') && next.runtimeEnvironmentId)
      ) {
        continue
      }
    }
    if (
      !next ||
      (authority && (repoId !== row.repoId || !sameWorkspaceAuthority(authority, next)))
    ) {
      return
    }
    authority = next
    repoId = row.repoId
  }
  if (authority) {
    return authority
  }
  // Folders, fixed workspaces and explicitly forwarded tabs may have no worktree row.
  const owner = resolveOwner(hostId ? state : focusFreeRouteStateOf(state), { workspaceId, hostId })
  return owner.kind === 'resolved' ? catalogAuthority(owner.owner) : undefined
}
