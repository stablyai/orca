import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { PairedServerWorkspaceRow } from '../../../shared/sidebar-list/feed-facts/paired-server-rows'
import type { Worktree } from '../../../shared/worktree/types'

export function worktreeFromPairedOwnershipRow(
  hostId: ExecutionHostId,
  row: Pick<PairedServerWorkspaceRow, 'worktreeId' | 'repoId' | 'path' | 'branch' | 'displayName'> &
    Partial<Pick<PairedServerWorkspaceRow, 'isMainWorktree' | 'isArchived' | 'instanceId'>>
): Worktree {
  const parsedHost = parseExecutionHostId(hostId)
  return {
    id: row.worktreeId,
    repoId: row.repoId,
    hostId,
    ...(parsedHost?.kind === 'runtime'
      ? { runtimeOwnerEnvironmentId: parsedHost.environmentId }
      : {}),
    path: row.path,
    head: '',
    branch: row.branch,
    isBare: false,
    isMainWorktree: row.isMainWorktree === true,
    displayName: row.displayName,
    comment: '',
    linkedIssue: null,
    linkedLinearIssue: null,
    linkedPR: null,
    isArchived: row.isArchived === true,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    ...(row.instanceId ? { instanceId: row.instanceId } : {})
  }
}
