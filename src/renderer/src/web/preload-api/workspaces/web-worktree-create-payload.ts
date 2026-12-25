import type { CreateWorktreeArgs } from '../../../../../shared/worktree/create-types'
import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '../../../../../shared/sidebar-list/feed/sidebar-inputs-switch'
import { pickApprovedSetupHashes } from '../../../../../shared/worktree/creation/approved-setup-hashes'

export function buildWebWorktreeCreateParams(args: CreateWorktreeArgs): Record<string, unknown> {
  return {
    repo: args.repoId,
    name: args.name,
    ...(args.nameWasGenerated ? { nameWasGenerated: true } : {}),
    ...(args.displayNameKind ? { displayNameKind: args.displayNameKind } : {}),
    baseBranch: args.baseBranch,
    ...(args.selectedGitMemberIds ? { selectedGitMemberIds: args.selectedGitMemberIds } : {}),
    ...(args.memberBaseBranches ? { memberBaseBranches: args.memberBaseBranches } : {}),
    compareBaseRef: args.compareBaseRef,
    branchNameOverride: args.branchNameOverride,
    ...(args.branchIntent ? { branchIntent: args.branchIntent } : {}),
    linkedIssue: args.linkedIssue,
    linkedPR: args.linkedPR,
    ...(args.linkedItems !== undefined ? { linkedItems: args.linkedItems } : {}),
    linkedLinearIssue: args.linkedLinearIssue,
    linkedLinearIssueWorkspaceId: args.linkedLinearIssueWorkspaceId,
    linkedLinearIssueOrganizationUrlKey: args.linkedLinearIssueOrganizationUrlKey,
    linkedGitLabIssue: args.linkedGitLabIssue,
    linkedGitLabMR: args.linkedGitLabMR,
    linkedBitbucketPR: args.linkedBitbucketPR,
    linkedAzureDevOpsPR: args.linkedAzureDevOpsPR,
    linkedGiteaPR: args.linkedGiteaPR,
    displayName: args.displayName,
    sparseCheckout: args.sparseCheckout,
    pushTarget: args.pushTarget,
    setupDecision: args.setupDecision,
    ...pickApprovedSetupHashes(args),
    createdWithAgent: args.createdWithAgent,
    pendingFirstAgentMessageRename: args.pendingFirstAgentMessageRename,
    ...(args.startup
      ? {
          startupCommand: args.startup.command,
          ...(args.startup.env ? { startupEnv: args.startup.env } : {}),
          ...(args.startup.launchConfig ? { startupLaunchConfig: args.startup.launchConfig } : {}),
          ...(args.startup.startupCommandDelivery
            ? { startupCommandDelivery: args.startup.startupCommandDelivery }
            : {}),
          activate: true
        }
      : {}),
    parentWorkspace: args.parentWorkspace,
    ...(args.parentWorkspace || args.crossStoreParent ? { parentWorkspaceOrigin: 'manual' } : {}),
    ...(args.crossStoreParent ? { crossStoreParent: args.crossStoreParent } : {}),
    ...(args.comment ? { comment: args.comment } : {}),
    workspaceStatus: args.workspaceStatus,
    manualOrder: args.manualOrder,
    ...(ORCA_SIDEBAR_INPUTS_IS_MAIN && args.creationId ? { creationId: args.creationId } : {}),
    ...(args.creationId ? { clientMutationId: args.creationId } : {})
  }
}
