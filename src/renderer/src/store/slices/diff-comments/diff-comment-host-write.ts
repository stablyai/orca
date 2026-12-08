import type { DiffComment } from '../../../../../shared/file-review/diff-comment-types'
import type { DiffCommentBaseMutation } from '../../../../../shared/file-review/diff-comment-mutation'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import { callRuntimeRpc } from '../../../runtime/rpc/calls/runtime-rpc-call'
import type { DiffCommentOwner } from './diff-comment-owner'
import { toRuntimeWorktreeSelector } from '../../../runtime/rpc/targets/runtime-worktree-selector'
import { callHostRoute } from '@/runtime/rpc/calls/host-route-call'
import { hostRouteForAuthority } from '@/runtime/rpc/targets/runtime-client-target'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { hasRuntimeRpcErrorCode } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'

// Why: a list sent without a base replaces the host's whole list, erasing other clients' notes.
type HostDiffCommentWrite =
  | { diffComments: DiffComment[]; diffCommentsBase: DiffComment[] }
  | Required<Pick<DiffCommentBaseMutation, 'deliveredDiffCommentSnapshots'>>

/** Persist a review-note change on its owning host and return the authoritative notes. */
export async function writeDiffCommentsToHost(
  owner: DiffCommentOwner,
  updates: HostDiffCommentWrite
): Promise<DiffComment[] | undefined> {
  const worktreeId = owner.worktreeId
  const scope = parseWorkspaceKey(worktreeId)
  if (scope?.type === 'folder' && owner.kind === 'folder') {
    const runtimeEnvironmentId = owner.runtimeEnvironmentId
    const updated = runtimeEnvironmentId
      ? (
          await callHostRoute<{ folderWorkspace: FolderWorkspace | null }>(
            // Why local: the folder's catalog row lives on the server even when it names an SSH target.
            hostRouteForAuthority({
              endpoint: { kind: 'environment', environmentId: runtimeEnvironmentId },
              at: 'local'
            }),
            'folderWorkspace.update',
            { folderWorkspaceId: scope.folderWorkspaceId, updates },
            { timeoutMs: 15_000 }
          )
        ).folderWorkspace
      : await window.api.folderWorkspaces.update({
          folderWorkspaceId: scope.folderWorkspaceId,
          updates
        })
    if (!updated || ('diffComments' in updates && !updated.diffComments)) {
      throw new Error('Failed to persist folder workspace review notes')
    }
    return updated.diffComments ?? []
  }
  if (owner.kind !== 'worktree') {
    throw new Error('The workspace host is unresolved; review notes were not saved.')
  }
  // The captured authority is the route: this app names the place it keeps the copy, a server owns its own.
  const { endpoint, at } = owner.authority
  if (endpoint.kind === 'self') {
    const meta = await window.api.worktrees.updateMeta({
      worktreeId,
      executionHostId: at,
      updates
    })
    // Why: main answers null when it refuses or drops the write; reporting success would lose the notes.
    if (!meta) {
      throw new Error('This computer did not save the review notes.')
    }
    return meta.diffComments ?? []
  }
  const { worktree } = await callRuntimeRpc<{ worktree?: { diffComments?: DiffComment[] } }>(
    { kind: 'environment', environmentId: endpoint.environmentId },
    'worktree.set',
    {
      worktree: toRuntimeWorktreeSelector(worktreeId),
      ...updates
    },
    { timeoutMs: 15_000 }
  )
  return worktree && (worktree.diffComments ?? [])
}

// Why a read: an empty folder update would bump updatedAt and schedule a catalog save.
async function readFolderFromHost(
  folderWorkspaceId: string,
  runtimeEnvironmentId: string | null
): Promise<FolderWorkspace | null> {
  if (!runtimeEnvironmentId) {
    return window.api.folderWorkspaces.get({ folderWorkspaceId })
  }
  // Why local: the folder's catalog row lives on the server even when it names an SSH target.
  const route = hostRouteForAuthority({
    endpoint: { kind: 'environment', environmentId: runtimeEnvironmentId },
    at: 'local'
  })
  try {
    return (
      await callHostRoute<{ folderWorkspace: FolderWorkspace | null }>(
        route,
        'folderWorkspace.show',
        { folderWorkspaceId },
        { timeoutMs: 15_000 }
      )
    ).folderWorkspace
  } catch (error) {
    if (!hasRuntimeRpcErrorCode(error, 'method_not_found')) {
      throw error
    }
  }
  // Older servers can only list the whole catalog.
  const { folderWorkspaces } = await callHostRoute<{ folderWorkspaces: FolderWorkspace[] }>(
    route,
    'folderWorkspace.list',
    undefined,
    { timeoutMs: 15_000 }
  )
  return folderWorkspaces.find((row) => row.id === folderWorkspaceId) ?? null
}

/** The notes a copy's host holds now; this computer's worktrees are read through an update that changes nothing. */
export async function readDiffCommentsFromHost(owner: DiffCommentOwner): Promise<DiffComment[]> {
  if (owner.kind === 'folder') {
    const scope = parseWorkspaceKey(owner.worktreeId)
    if (scope?.type !== 'folder') {
      throw new Error('The workspace host is unresolved; review notes were not read.')
    }
    const folder = await readFolderFromHost(scope.folderWorkspaceId, owner.runtimeEnvironmentId)
    if (!folder) {
      throw new Error('The folder workspace is gone; review notes were not read.')
    }
    return folder.diffComments ?? []
  }
  const { endpoint, at } = owner.authority
  if (endpoint.kind === 'self') {
    const meta = await window.api.worktrees.updateMeta({
      worktreeId: owner.worktreeId,
      executionHostId: at,
      updates: {}
    })
    if (!meta) {
      throw new Error('This computer did not answer with the review notes.')
    }
    return meta.diffComments ?? []
  }
  const { worktree } = await callRuntimeRpc<{ worktree?: { diffComments?: DiffComment[] } }>(
    { kind: 'environment', environmentId: endpoint.environmentId },
    'worktree.show',
    { worktree: toRuntimeWorktreeSelector(owner.worktreeId) },
    { timeoutMs: 15_000 }
  )
  return worktree?.diffComments ?? []
}
