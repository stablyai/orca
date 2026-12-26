import { randomUUID } from 'node:crypto'
import path from 'node:path'
import type { Repo } from '../../../../shared/repository/repo-types'
import { getProjectHostSetupWorktreeMeta } from '../../../../shared/project/host-setup/project-host-setup-lookup'
import type { CreateWorktreeResult } from '../../../../shared/worktree/create-types'
import type { Store } from '../../../persistence/loading-store/store'
import type { CreateWorktreeArgsWithSystemProvenance } from '../ipc-context-schemas'
import { getFolderWorkspaceInstanceId, mergeFolderWorkspace } from '../folder-workspace-model'
import { resolveWorktreeCreateDisplayNameRequest } from '../../../workspaces/creation/worktree-display-name'
import { getCommittedStoreTrustedOrcaHooks } from '../../../runtime/client/mutate-trusted-orca-hooks'
import { persistRuntimeCreatedWorktreeMeta } from '../../../runtime/workspaces/creation/runtime-created-worktree-manual-order'
import {
  isPreparedFolderSetup,
  prepareFolderWorktreeSetup
} from '../../../runtime/workspaces/creation/runtime-folder-worktree-setup'
import { maybeMaterializePlainFolderTaskFolder } from '../../../runtime/workspaces/task-folder/plain-folder-task-folder-plan'
import { cleanupCompanionMembersForWorktree } from '../../../runtime/workspaces/task-folder/project-worktree-companion-cleanup'
import { getLocalProjectWorktreeGitOptions } from '../../../workspaces/execution-host/project-runtime-git-options'

export async function createFolderWorkspace(
  args: CreateWorktreeArgsWithSystemProvenance,
  repo: Repo,
  store: Store
): Promise<CreateWorktreeResult> {
  const now = Date.now()
  const instanceId = randomUUID()
  const worktreeId = getFolderWorkspaceInstanceId(repo, instanceId)
  const displayNameRequest = resolveWorktreeCreateDisplayNameRequest(
    args.displayName,
    args.displayNameKind,
    args.name,
    args.cliProvenance?.kind === 'created-by-cli',
    args.nameWasGenerated === true
  )
  const materializedTaskFolder = await maybeMaterializePlainFolderTaskFolder({
    store,
    repo,
    settings: store.getSettings(),
    requestedName: args.branchNameOverride || displayNameRequest.value || args.name,
    branchNameOverride: args.branchNameOverride,
    baseBranch: args.baseBranch,
    memberBaseBranches: args.memberBaseBranches,
    selectedGitMemberIds: args.selectedGitMemberIds,
    fallbackId: instanceId
  })
  let persisted: ReturnType<typeof persistRuntimeCreatedWorktreeMeta>
  try {
    persisted = persistRuntimeCreatedWorktreeMeta(
      store,
      repo,
      worktreeId,
      {
        manualOrder: args.manualOrder,
        manualOrderPlacement: args.manualOrderPlacement
      },
      now,
      {
        instanceId,
        ...(store.getProjectHostSetups
          ? getProjectHostSetupWorktreeMeta(store.getProjectHostSetups(), repo)
          : {}),
        ...(materializedTaskFolder
          ? {
              taskFolderId: materializedTaskFolder.taskFolderId,
              taskFolderRoot: materializedTaskFolder.taskFolderRoot,
              taskFolderMembers: materializedTaskFolder.members
            }
          : {}),
        displayName:
          displayNameRequest.value ||
          args.name ||
          (materializedTaskFolder ? path.basename(materializedTaskFolder.taskFolderRoot) : ''),
        ...(displayNameRequest.kind === 'user' && displayNameRequest.value
          ? { displayNameIsPinned: true }
          : {}),
        lastActivityAt: now,
        createdAt: now,
        orcaCreatedAt: now,
        orcaCreationSource: 'desktop',
        creatorProvenance: { kind: 'host' },
        ...(args.automationProvenance ? { automationProvenance: args.automationProvenance } : {}),
        ...(args.cliProvenance ? { cliProvenance: args.cliProvenance } : {}),
        ...(args.createdWithAgent ? { createdWithAgent: args.createdWithAgent } : {}),
        ...(args.comment ? { comment: args.comment } : {}),
        ...(args.linkedIssue !== undefined ? { linkedIssue: args.linkedIssue } : {}),
        ...(args.linkedPR !== undefined ? { linkedPR: args.linkedPR } : {}),
        ...(args.linkedLinearIssue !== undefined
          ? { linkedLinearIssue: args.linkedLinearIssue }
          : {}),
        ...(args.linkedLinearIssueWorkspaceId !== undefined
          ? { linkedLinearIssueWorkspaceId: args.linkedLinearIssueWorkspaceId }
          : {}),
        ...(args.linkedLinearIssueOrganizationUrlKey !== undefined
          ? { linkedLinearIssueOrganizationUrlKey: args.linkedLinearIssueOrganizationUrlKey }
          : {}),
        ...(args.workspaceStatus !== undefined ? { workspaceStatus: args.workspaceStatus } : {}),
        ...(args.linkedGitLabIssue !== undefined
          ? { linkedGitLabIssue: args.linkedGitLabIssue }
          : {}),
        ...(args.linkedGitLabMR !== undefined ? { linkedGitLabMR: args.linkedGitLabMR } : {}),
        ...(args.linkedBitbucketPR !== undefined
          ? { linkedBitbucketPR: args.linkedBitbucketPR }
          : {}),
        ...(args.linkedAzureDevOpsPR !== undefined
          ? { linkedAzureDevOpsPR: args.linkedAzureDevOpsPR }
          : {}),
        ...(args.linkedGiteaPR !== undefined ? { linkedGiteaPR: args.linkedGiteaPR } : {}),
        ...(args.linkedWorkItem !== undefined ? { linkedWorkItem: args.linkedWorkItem } : {}),
        ...(args.linkedItems !== undefined ? { linkedItems: args.linkedItems } : {}),
        ...(args.linkedTaskSourceContext !== undefined
          ? { linkedTaskSourceContext: args.linkedTaskSourceContext }
          : {})
      },
      Boolean(args.parentWorkspace || args.crossStoreParent)
    )
  } catch (error) {
    if (materializedTaskFolder) {
      await cleanupCompanionMembersForWorktree({
        taskFolderRoot: materializedTaskFolder.taskFolderRoot,
        members: materializedTaskFolder.members,
        anchorCheckoutPath: '',
        force: true,
        forceBranchDelete: true,
        deleteBranch: true
      }).catch(() => undefined)
    }
    throw error
  }
  const { meta, companionManualOrderUpdates } = persisted
  const worktree = mergeFolderWorkspace(repo, worktreeId, meta)
  // The window opens the Setup tab from `setup`, as for a new worktree.
  const prepared = await prepareFolderWorktreeSetup({
    // A desktop create is the user's act, as for a new worktree.
    request: { ...args, wslUserAct: true },
    repo,
    worktree,
    settings: store.getSettings(),
    runtimeTarget: () => getLocalProjectWorktreeGitOptions(store, repo),
    shouldUseSetupRunner: true,
    trust: {
      trustedOrcaHooks: getCommittedStoreTrustedOrcaHooks(store),
      repos: store.getRepos()
    }
  })
  const setup = isPreparedFolderSetup(prepared) ? prepared : undefined
  const warning = [prepared?.warning, materializedTaskFolder?.warning].filter(Boolean).join(' ')
  return {
    worktree,
    ...(companionManualOrderUpdates.length > 0 ? { companionManualOrderUpdates } : {}),
    ...(setup?.setup ? { setup: setup.setup } : {}),
    ...(setup?.setupTrustMismatch ? { setupTrustMismatch: setup.setupTrustMismatch } : {}),
    ...(warning ? { warning } : {})
  }
}
