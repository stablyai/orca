import { randomUUID } from 'node:crypto'
import path from 'node:path'
import type { Repo } from '../../../shared/repository/repo-types'
import { getProjectHostSetupWorktreeMeta } from '../../../shared/project/host-setup/project-host-setup-lookup'
import type { CreateWorktreeResult } from '../../../shared/worktree/create-types'
import type { Store } from '../../persistence/loading-store/store'
import type { CreateWorktreeArgsWithSystemProvenance } from './local/local-create-context'
import {
  getFolderWorkspaceInstanceId,
  mergeFolderWorkspace
} from '../catalog/folder-workspace-model'
import { resolveWorktreeCreateDisplayNameRequest } from './worktree-display-name'
import { hostWorktreeTargetForRepo } from '../../persistence/host-qualified-worktree-meta'
import { getCommittedStoreTrustedOrcaHooks } from '../../runtime/client/mutate-trusted-orca-hooks'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import type { Worktree } from '../../../shared/worktree/types'
import {
  isPreparedFolderSetup,
  prepareFolderWorktreeSetup
} from '../../runtime/workspaces/creation/runtime-folder-worktree-setup'
import { maybeMaterializePlainFolderTaskFolder } from '../../runtime/workspaces/task-folder/plain-folder-task-folder-plan'
import { cleanupCompanionMembersForWorktree } from '../../runtime/workspaces/task-folder/project-worktree-companion-cleanup'
import { getLocalProjectWorktreeGitOptions } from '../execution-host/project-runtime-git-options'

/** Metadata a new folder-project workspace gets, shared by folder workspaces and Perforce copies. */
export function folderWorkspaceCreateMeta(
  args: CreateWorktreeArgsWithSystemProvenance,
  repo: Repo,
  store: Store,
  now: number
): Partial<WorktreeMeta> {
  const displayNameRequest = resolveWorktreeCreateDisplayNameRequest(
    args.displayName,
    args.displayNameKind,
    args.name,
    args.cliProvenance?.kind === 'created-by-cli',
    args.nameWasGenerated === true
  )
  return {
    ...(store.getProjectHostSetups
      ? getProjectHostSetupWorktreeMeta(store.getProjectHostSetups(), repo)
      : {}),
    displayName: displayNameRequest.value || args.name,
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
    ...(args.linkedLinearIssue !== undefined ? { linkedLinearIssue: args.linkedLinearIssue } : {}),
    ...(args.linkedLinearIssueWorkspaceId !== undefined
      ? { linkedLinearIssueWorkspaceId: args.linkedLinearIssueWorkspaceId }
      : {}),
    ...(args.linkedLinearIssueOrganizationUrlKey !== undefined
      ? { linkedLinearIssueOrganizationUrlKey: args.linkedLinearIssueOrganizationUrlKey }
      : {}),
    ...(args.manualOrder !== undefined ? { manualOrder: args.manualOrder } : {}),
    ...(args.workspaceStatus !== undefined ? { workspaceStatus: args.workspaceStatus } : {}),
    ...(args.linkedGitLabIssue !== undefined ? { linkedGitLabIssue: args.linkedGitLabIssue } : {}),
    ...(args.linkedGitLabMR !== undefined ? { linkedGitLabMR: args.linkedGitLabMR } : {}),
    ...(args.linkedBitbucketPR !== undefined ? { linkedBitbucketPR: args.linkedBitbucketPR } : {}),
    ...(args.linkedAzureDevOpsPR !== undefined
      ? { linkedAzureDevOpsPR: args.linkedAzureDevOpsPR }
      : {}),
    ...(args.linkedGiteaPR !== undefined ? { linkedGiteaPR: args.linkedGiteaPR } : {}),
    ...(args.linkedWorkItem !== undefined ? { linkedWorkItem: args.linkedWorkItem } : {}),
    ...(args.linkedItems !== undefined ? { linkedItems: args.linkedItems } : {}),
    ...(args.linkedTaskSourceContext !== undefined
      ? { linkedTaskSourceContext: args.linkedTaskSourceContext }
      : {})
  }
}

// Desktop IPC flow only; the runtime has its own in runtime/workspaces/creation/runtime-folder-worktree-create.ts.
export async function createFolderWorkspace(
  args: CreateWorktreeArgsWithSystemProvenance,
  repo: Repo,
  store: Store
): Promise<CreateWorktreeResult> {
  const now = Date.now()
  const instanceId = randomUUID()
  const worktreeId = getFolderWorkspaceInstanceId(repo, instanceId)
  const baseMeta = folderWorkspaceCreateMeta(args, repo, store, now)
  const materializedTaskFolder = await maybeMaterializePlainFolderTaskFolder({
    store,
    repo,
    settings: store.getSettings(),
    requestedName: args.branchNameOverride || baseMeta.displayName,
    branchNameOverride: args.branchNameOverride,
    baseBranch: args.baseBranch,
    memberBaseBranches: args.memberBaseBranches,
    selectedGitMemberIds: args.selectedGitMemberIds,
    fallbackId: instanceId
  })
  let meta: ReturnType<Store['setWorktreeMeta']>
  try {
    meta = store.setWorktreeMeta(hostWorktreeTargetForRepo(worktreeId, repo), {
      instanceId,
      ...baseMeta,
      ...(materializedTaskFolder
        ? {
            taskFolderId: materializedTaskFolder.taskFolderId,
            taskFolderRoot: materializedTaskFolder.taskFolderRoot,
            taskFolderMembers: materializedTaskFolder.members,
            displayName:
              baseMeta.displayName || path.basename(materializedTaskFolder.taskFolderRoot)
          }
        : {})
    })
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
  const worktree = mergeFolderWorkspace(repo, worktreeId, meta)
  return {
    worktree,
    ...(await prepareFolderWorkspaceCreateSetup(
      args,
      repo,
      store,
      worktree,
      materializedTaskFolder?.warning
    ))
  }
}

/** Setup for a new folder-project workspace; the window opens the Setup tab from `setup`, as for a new worktree. */
export async function prepareFolderWorkspaceCreateSetup(
  args: CreateWorktreeArgsWithSystemProvenance,
  repo: Repo,
  store: Store,
  worktree: Pick<Worktree, 'id' | 'path' | 'displayName'>,
  taskFolderWarning?: string
): Promise<Pick<CreateWorktreeResult, 'setup' | 'setupTrustMismatch' | 'warning'>> {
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
  const warning = [prepared?.warning, taskFolderWarning].filter(Boolean).join(' ')
  return {
    ...(setup?.setup ? { setup: setup.setup } : {}),
    ...(setup?.setupTrustMismatch ? { setupTrustMismatch: setup.setupTrustMismatch } : {}),
    ...(warning ? { warning } : {})
  }
}
