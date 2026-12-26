import { randomUUID } from 'node:crypto'
import type { Repo } from '../../../shared/repository/repo-types'
import { DEFAULT_WORKSPACE_STATUS_ID } from '../../../shared/workspace/status/workspace-statuses'
import {
  FOLDER_WORKSPACE_INSTANCE_SEPARATOR,
  getRepoMainWorktreeId,
  splitWorktreeId
} from '../../../shared/worktree/id'
import { isPerforceCopyWorktreeIdForRepo } from '../../../shared/worktree/perforce-copy-worktree'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import type { Worktree } from '../../../shared/worktree/types'
import { normalizeWorkspaceCreatorProvenance } from '../../../shared/workspace/identity/workspace-creator-provenance'

export function getFolderWorkspaceRootId(repo: Repo): string {
  return getRepoMainWorktreeId(repo)
}

export function getFolderWorkspaceInstanceId(repo: Repo, instanceId: string): string {
  return `${getFolderWorkspaceRootId(repo)}${FOLDER_WORKSPACE_INSTANCE_SEPARATOR}${instanceId}`
}

export function getFolderWorkspaceInstanceIdentity(repo: Repo, worktreeId: string): string {
  const prefix = `${getFolderWorkspaceRootId(repo)}${FOLDER_WORKSPACE_INSTANCE_SEPARATOR}`
  return worktreeId.startsWith(prefix) ? worktreeId.slice(prefix.length) : randomUUID()
}

export function isFolderWorkspaceIdForRepo(repo: Repo, worktreeId: string): boolean {
  const rootId = getFolderWorkspaceRootId(repo)
  return (
    worktreeId === rootId ||
    (worktreeId.length > rootId.length &&
      worktreeId.startsWith(rootId) &&
      worktreeId.startsWith(FOLDER_WORKSPACE_INSTANCE_SEPARATOR, rootId.length))
  )
}

/** Folder workspaces plus Perforce copies: every worktree a folder project lists. */
export function isFolderRepoWorktreeIdForRepo(repo: Repo, worktreeId: string): boolean {
  return (
    isFolderWorkspaceIdForRepo(repo, worktreeId) ||
    isPerforceCopyWorktreeIdForRepo(repo, worktreeId)
  )
}

function folderRepoWorktreePath(repo: Repo, worktreeId: string, meta: WorktreeMeta): string {
  // Why: a Perforce copy has its own folder; folder workspaces all share the project folder.
  return isPerforceCopyWorktreeIdForRepo(repo, worktreeId)
    ? (splitWorktreeId(worktreeId)?.worktreePath ?? repo.path)
    : meta.taskFolderRoot || repo.path
}

export function mergeFolderWorkspace(repo: Repo, worktreeId: string, meta: WorktreeMeta): Worktree {
  const creatorProvenance = normalizeWorkspaceCreatorProvenance(meta.creatorProvenance)
  const taskFolderBranch =
    meta.taskFolderMembers?.find((member) => member.kind === 'git' && member.branch)?.branch ?? ''
  return {
    id: worktreeId,
    ...(meta.instanceId !== undefined ? { instanceId: meta.instanceId } : {}),
    repoId: repo.id,
    ...(meta.projectId !== undefined ? { projectId: meta.projectId } : {}),
    ...(meta.hostId !== undefined ? { hostId: meta.hostId } : {}),
    ...(meta.projectHostSetupId !== undefined
      ? { projectHostSetupId: meta.projectHostSetupId }
      : {}),
    ...(meta.taskFolderId !== undefined ? { taskFolderId: meta.taskFolderId } : {}),
    ...(meta.taskFolderRoot !== undefined ? { taskFolderRoot: meta.taskFolderRoot } : {}),
    ...(meta.taskFolderMembers !== undefined ? { taskFolderMembers: meta.taskFolderMembers } : {}),
    path: folderRepoWorktreePath(repo, worktreeId, meta),
    ...(meta.perforceStream ? { perforceStream: meta.perforceStream } : {}),
    head: '',
    branch: taskFolderBranch,
    isBare: false,
    isMainWorktree: worktreeId === getFolderWorkspaceRootId(repo),
    displayName: meta.displayName || repo.displayName,
    comment: meta.comment || '',
    linkedIssue: meta.linkedIssue ?? null,
    linkedPR: meta.linkedPR ?? null,
    linkedLinearIssue: meta.linkedLinearIssue ?? null,
    linkedLinearIssueWorkspaceId: meta.linkedLinearIssueWorkspaceId ?? null,
    linkedLinearIssueOrganizationUrlKey: meta.linkedLinearIssueOrganizationUrlKey ?? null,
    linkedGitLabMR: meta.linkedGitLabMR ?? null,
    linkedGitLabIssue: meta.linkedGitLabIssue ?? null,
    linkedBitbucketPR: meta.linkedBitbucketPR ?? null,
    linkedAzureDevOpsPR: meta.linkedAzureDevOpsPR ?? null,
    linkedGiteaPR: meta.linkedGiteaPR ?? null,
    linkedWorkItem: meta.linkedWorkItem ?? null,
    ...(meta.linkedItems !== undefined ? { linkedItems: meta.linkedItems } : {}),
    linkedTaskSourceContext: meta.linkedTaskSourceContext ?? null,
    isArchived: meta.isArchived ?? false,
    isUnread: meta.isUnread ?? false,
    isPinned: meta.isPinned ?? false,
    sortOrder: meta.sortOrder ?? 0,
    ...(meta.manualOrder !== undefined ? { manualOrder: meta.manualOrder } : {}),
    lastActivityAt: meta.lastActivityAt ?? 0,
    ...(meta.smartTier !== undefined ? { smartTier: meta.smartTier, smartAt: meta.smartAt } : {}),
    ...(meta.createdAt !== undefined ? { createdAt: meta.createdAt } : {}),
    ...(meta.createdWithAgent !== undefined ? { createdWithAgent: meta.createdWithAgent } : {}),
    ...(meta.automationProvenance !== undefined
      ? { automationProvenance: meta.automationProvenance }
      : {}),
    ...(meta.cliProvenance !== undefined ? { cliProvenance: meta.cliProvenance } : {}),
    ...(meta.orchestrationProvenance !== undefined
      ? { orchestrationProvenance: meta.orchestrationProvenance }
      : {}),
    ...(meta.botOwner !== undefined ? { botOwner: meta.botOwner } : {}),
    ...(meta.priorWorktreeIds !== undefined ? { priorWorktreeIds: meta.priorWorktreeIds } : {}),
    workspaceStatus: meta.workspaceStatus ?? DEFAULT_WORKSPACE_STATUS_ID,
    diffComments: meta.diffComments,
    mobileDiffReview: meta.mobileDiffReview,
    ...(creatorProvenance ? { creatorProvenance } : {})
  }
}
