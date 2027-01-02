import { randomUUID } from 'node:crypto'
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import { getProjectHostSetupWorktreeMeta } from '../../../shared/project/host-setup/project-host-setup-lookup'
import type { ProjectHostSetup } from '../../../shared/project/project-types'
import type { Repo } from '../../../shared/repository/repo-types'
import type { CreateWorktreeArgs } from '../../../shared/worktree/create-types'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import type { GitPushTarget } from '../../../shared/worktree/types'
import { createLinksHostedReview } from '#shared/worktree/hosted-review/hosted-review-links'
import { pushTargetWithLocalBranch } from '../../git/remotes/worktree-push-target-ownership'
import { resolveWorktreeCreateDisplayNameMeta } from './worktree-display-name'
import { getWorktreeCreationLayout } from '../paths/worktree-logic'
import type { WorktreeMetaCreateMutation } from '../../persistence/loading-store/worktree-metadata/worktree-meta-write-normalization'
import type { MaterializedTaskFolder } from './worktree-create-task-folder'

type RequestedMeta = Partial<
  Pick<
    WorktreeMeta,
    | 'linkedIssue'
    | 'linkedPR'
    | 'linkedLinearIssue'
    | 'linkedLinearIssueWorkspaceId'
    | 'linkedLinearIssueOrganizationUrlKey'
    | 'linkedGitLabIssue'
    | 'linkedGitLabMR'
    | 'linkedBitbucketPR'
    | 'linkedAzureDevOpsPR'
    | 'linkedGiteaPR'
    | 'linkedWorkItem'
    | 'linkedItems'
    | 'linkedTaskSourceContext'
    | 'manualOrder'
    | 'workspaceStatus'
  >
>

/** The row fields every local create writes; callers add their own comment and provenance. */
export function buildCreatedWorktreeMeta(args: {
  request: RequestedMeta &
    Pick<CreateWorktreeArgs, 'branchIntent' | 'compareBaseRef' | 'pendingFirstAgentMessageRename'>
  source: NonNullable<WorktreeMeta['orcaCreationSource']>
  repo: Repo
  projectHostSetups: readonly ProjectHostSetup[]
  settings: Parameters<typeof getWorktreeCreationLayout>[1]
  createdAt: number
  taskFolder: MaterializedTaskFolder | null
  /** The commit-ish checked out, before any separate compare target. */
  baseRef: string
  branchName: string
  checkoutExistingBranch: boolean
  pushTarget: GitPushTarget | undefined
  sparseDirectories: string[]
  sparsePresetId: string | undefined
  displayName: {
    requested: string | undefined
    kind: CreateWorktreeArgs['displayNameKind']
    fallback: { requestedName: string; sanitizedName: string }
  }
  createdWithAgent: TuiAgent | undefined
}): Partial<WorktreeMeta> & WorktreeMetaCreateMutation {
  const { request, repo, createdAt, taskFolder, branchName, createdWithAgent } = args
  // Review head SHA/ref seeds creation; Source Control comparison uses the review target branch.
  const baseRef = request.compareBaseRef ?? args.baseRef
  return {
    // Path IDs can be reused after external deletion; rotate instance identity to reject stale lineage.
    instanceId: randomUUID(),
    replaceExisting: true,
    ...getProjectHostSetupWorktreeMeta(args.projectHostSetups, repo),
    ...(taskFolder
      ? {
          taskFolderId: taskFolder.taskFolderId,
          taskFolderRoot: taskFolder.taskFolderRoot,
          taskFolderMembers: taskFolder.members
        }
      : {}),
    // Seed final activity ordering before scroll-to-reveal so later refresh cannot move the row.
    lastActivityAt: createdAt,
    // createdAt protects the new worktree from ambient PTY bumps for CREATE_GRACE_MS.
    createdAt,
    orcaCreatedAt: createdAt,
    orcaCreationSource: args.source,
    orcaCreationWorkspaceLayout: getWorktreeCreationLayout(repo, args.settings),
    baseRef,
    ...(args.checkoutExistingBranch || request.branchIntent === 'open-existing-v2'
      ? { preserveBranchOnDelete: true }
      : {}),
    ...(args.pushTarget
      ? { pushTarget: pushTargetWithLocalBranch(args.pushTarget, branchName) }
      : {}),
    // A branch still awaiting its first message gets renamed, so its name proves nothing.
    ...(createLinksHostedReview(request) && !request.pendingFirstAgentMessageRename
      ? { reviewLinkBranch: branchName }
      : {}),
    ...resolveWorktreeCreateDisplayNameMeta(
      args.displayName.requested,
      branchName,
      args.displayName.kind,
      args.displayName.fallback
    ),
    ...(args.sparseDirectories.length > 0
      ? {
          sparseDirectories: args.sparseDirectories,
          sparseBaseRef: baseRef,
          sparsePresetId: args.sparsePresetId
        }
      : {}),
    ...(createdWithAgent ? { createdWithAgent } : {}),
    ...(request.pendingFirstAgentMessageRename === true && createdWithAgent
      ? { pendingFirstAgentMessageRename: true }
      : {}),
    ...definedRequestMeta(request)
  }
}

function definedRequestMeta(request: RequestedMeta): RequestedMeta {
  return {
    ...(request.linkedIssue !== undefined ? { linkedIssue: request.linkedIssue } : {}),
    ...(request.linkedPR !== undefined ? { linkedPR: request.linkedPR } : {}),
    ...(request.linkedLinearIssue !== undefined
      ? { linkedLinearIssue: request.linkedLinearIssue }
      : {}),
    ...(request.linkedLinearIssueWorkspaceId !== undefined
      ? { linkedLinearIssueWorkspaceId: request.linkedLinearIssueWorkspaceId }
      : {}),
    ...(request.linkedLinearIssueOrganizationUrlKey !== undefined
      ? { linkedLinearIssueOrganizationUrlKey: request.linkedLinearIssueOrganizationUrlKey }
      : {}),
    ...(request.linkedGitLabIssue !== undefined
      ? { linkedGitLabIssue: request.linkedGitLabIssue }
      : {}),
    ...(request.linkedGitLabMR !== undefined ? { linkedGitLabMR: request.linkedGitLabMR } : {}),
    ...(request.linkedBitbucketPR !== undefined
      ? { linkedBitbucketPR: request.linkedBitbucketPR }
      : {}),
    ...(request.linkedAzureDevOpsPR !== undefined
      ? { linkedAzureDevOpsPR: request.linkedAzureDevOpsPR }
      : {}),
    ...(request.linkedGiteaPR !== undefined ? { linkedGiteaPR: request.linkedGiteaPR } : {}),
    ...(request.linkedWorkItem !== undefined ? { linkedWorkItem: request.linkedWorkItem } : {}),
    ...(request.linkedItems !== undefined ? { linkedItems: request.linkedItems } : {}),
    ...(request.linkedTaskSourceContext !== undefined
      ? { linkedTaskSourceContext: request.linkedTaskSourceContext }
      : {}),
    ...(request.manualOrder !== undefined ? { manualOrder: request.manualOrder } : {}),
    ...(request.workspaceStatus !== undefined ? { workspaceStatus: request.workspaceStatus } : {})
  }
}
