import fs from 'node:fs/promises'
import path from 'node:path'
import { normalizeWorktreeIncludeRelativePath } from '../../../../shared/file-access/worktree-include-relative-path'
import type { LocalGitExecOptions } from '../../../git/refs/resolution/repo-default-base-ref'
import { randomUUID } from 'node:crypto'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { getProjectHostSetupWorktreeMeta } from '../../../../shared/project/host-setup/project-host-setup-lookup'
import type { GitWorktreeInfo, GitPushTarget, Worktree } from '../../../../shared/worktree/types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { CreateWorktreeArgs } from '../../../../shared/worktree/create-types'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { resolveWorktreeIncludePaths } from '../../../git/worktrees/content-paths/worktree-include-file'
import { formatWorktreeIncludeCopyWarning } from '../../../ipc/worktrees/linked-paths/worktree-include-copy-budget'
import { getWorktreeCreationLayout } from '../../../ipc/worktrees/paths/worktree-logic'
import { mergeWorktree } from '../../../ipc/worktrees/metadata/worktree-metadata-merge'
import { resolveWorktreeCreateDisplayNameMeta } from '../../../ipc/worktrees/creation/worktree-display-name'
import {
  createWorktreeCopiedPaths,
  createWorktreeLinkedPaths,
  createWorktreeSharedPaths
} from '../../../ipc/worktrees/linked-paths/worktree-symlinks'
import { resolveWorktreeSharedDirectories } from '../../../git/worktrees/content-paths/worktree-shared-directories'
import type { RuntimeManagedWorktreeCreateArgs } from './runtime-managed-worktree-create-types'
import type { RemoteTrackingBase } from '../../repositories/runtime-remote-fetch-controller'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { releaseForgottenWorktreePaths } from '../../../ipc/worktrees/removal/forgotten-worktree-paths'
import { attributedSparsePresetId } from '../../../ipc/repos/sparse-preset-attribution'
import type { WorktreeCreateTimingRecorder } from '../../../workspaces/creation/worktree-create-timing'
import { hostWorktreeTargetForRepo } from '../../../persistence/host-qualified-worktree-meta'
import { removeWorktree } from '../../../git/worktrees/removal/worktree-removal'
import { isTaskFolderNestedRollbackFailure } from '../task-folder/task-folder-rollback-state'
import { pushTargetWithLocalBranch } from '../../../git/remotes/worktree-push-target-ownership'
import {
  materializeCompanionMembersForWorktree,
  rollbackCreatedCompanionMembers,
  type ProjectMultiMemberWorktreePlan
} from '../task-folder/project-worktree-companion-members'
import { isTaskFolderNestedMember } from '../../../../shared/project/task-folder/task-folder-nested-members'

export async function materializeRuntimeLocalWorktree<T>(args: {
  request: RuntimeManagedWorktreeCreateArgs
  repo: Repo
  store: RuntimeStore
  settings: Parameters<typeof getWorktreeCreationLayout>[1] & {
    refreshLocalBaseRefOnWorktreeCreate?: boolean
  }
  created: GitWorktreeInfo
  remoteTrackingBase: RemoteTrackingBase | null
  sparseDirectories: string[]
  configuredPushTarget?: GitPushTarget
  checkoutExistingBranch: boolean
  baseBranch: string
  branchName: string
  effectiveRequestedName: string
  requestedDisplayName?: string
  displayNameKind: CreateWorktreeArgs['displayNameKind']
  effectiveSanitizedName: string
  effectiveCreatedWithAgent?: TuiAgent
  localWorktreeGitOptions: LocalGitExecOptions
  multiMemberPlan?: ProjectMultiMemberWorktreePlan | null
  taskFolderRootPath?: string
  onMetadataPersisted: (worktree: Worktree) => T
  timing: WorktreeCreateTimingRecorder
}): Promise<{
  worktree: Worktree
  metadataResult: T
  staleBaseWarning?: string
  includeCopyWarning?: string
}> {
  const {
    request,
    repo,
    store,
    settings,
    created,
    remoteTrackingBase,
    sparseDirectories,
    configuredPushTarget,
    checkoutExistingBranch,
    baseBranch,
    branchName,
    effectiveRequestedName,
    requestedDisplayName,
    displayNameKind,
    effectiveSanitizedName,
    effectiveCreatedWithAgent,
    localWorktreeGitOptions,
    timing
  } = args
  const worktreeId = `${repo.id}::${created.path}`
  let materializedTaskFolder: Awaited<
    ReturnType<typeof materializeCompanionMembersForWorktree>
  > | null = null
  if (args.multiMemberPlan && args.taskFolderRootPath) {
    try {
      materializedTaskFolder = await materializeCompanionMembersForWorktree({
        plan: args.multiMemberPlan,
        taskRootPath: args.taskFolderRootPath,
        anchorCheckoutPath: created.path,
        branchName,
        refreshRemoteBase: settings.refreshLocalBaseRefOnWorktreeCreate,
        memberBaseBranches: request.memberBaseBranches
      })
    } catch (error) {
      if (!isTaskFolderNestedRollbackFailure(error)) {
        await removeWorktree(repo.path, created.path, true, {
          ...localWorktreeGitOptions,
          deleteBranch: !checkoutExistingBranch,
          forceBranchDelete: !checkoutExistingBranch
        }).catch(() => undefined)
        await fs.rmdir(args.taskFolderRootPath).catch(() => undefined)
      }
      throw error
    }
  }
  const now = Date.now()
  const metadataBaseRef = request.compareBaseRef ?? remoteTrackingBase?.ref ?? baseBranch
  const displayNameMeta = resolveWorktreeCreateDisplayNameMeta(
    requestedDisplayName,
    branchName,
    displayNameKind,
    { requestedName: effectiveRequestedName, sanitizedName: effectiveSanitizedName }
  )
  let meta: ReturnType<RuntimeStore['setWorktreeMeta']>
  try {
    meta = timing.timeSync('persist_metadata', () =>
      store.setWorktreeMeta(hostWorktreeTargetForRepo(worktreeId, repo), {
        instanceId: randomUUID(),
        replaceExisting: true,
        ...getProjectHostSetupWorktreeMeta(store.getProjectHostSetups?.() ?? [], repo),
        ...(materializedTaskFolder
          ? {
              taskFolderId: materializedTaskFolder.taskFolderId,
              taskFolderRoot: materializedTaskFolder.taskFolderRoot,
              taskFolderMembers: materializedTaskFolder.members
            }
          : {}),
        lastActivityAt: now,
        createdAt: now,
        orcaCreatedAt: now,
        orcaCreationSource: 'runtime',
        orcaCreationWorkspaceLayout: getWorktreeCreationLayout(repo, settings),
        ...displayNameMeta,
        baseRef: metadataBaseRef,
        ...(checkoutExistingBranch || request.branchIntent === 'open-existing-v2'
          ? { preserveBranchOnDelete: true }
          : {}),
        ...(configuredPushTarget
          ? { pushTarget: pushTargetWithLocalBranch(configuredPushTarget, branchName) }
          : {}),
        ...(sparseDirectories.length > 0
          ? {
              sparseDirectories,
              sparseBaseRef: metadataBaseRef,
              sparsePresetId: attributedSparsePresetId(
                () => store.getSparsePresets?.(repo.id) ?? [],
                repo.id,
                request.sparseCheckout?.presetId,
                sparseDirectories
              )
            }
          : {}),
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
        ...(effectiveCreatedWithAgent ? { createdWithAgent: effectiveCreatedWithAgent } : {}),
        ...(request.pendingFirstAgentMessageRename === true && effectiveCreatedWithAgent
          ? { pendingFirstAgentMessageRename: true }
          : {}),
        automationProvenance: request.automationProvenance,
        cliProvenance: request.cliProvenance,
        orchestrationProvenance: request.orchestrationProvenance,
        botOwner: request.botOwner,
        creatorProvenance: request.creatorProvenance ?? { kind: 'host' },
        ...(request.comment !== undefined ? { comment: request.comment } : {}),
        ...(request.manualOrder !== undefined ? { manualOrder: request.manualOrder } : {}),
        ...(request.workspaceStatus !== undefined
          ? { workspaceStatus: request.workspaceStatus }
          : {})
      })
    )
  } catch (error) {
    if (materializedTaskFolder) {
      await rollbackCreatedCompanionMembers({
        taskFolderRoot: materializedTaskFolder.taskFolderRoot,
        members: materializedTaskFolder.members,
        anchorCheckoutPath: created.path,
        force: true,
        forceBranchDelete: !checkoutExistingBranch,
        deleteBranch: !checkoutExistingBranch,
        removeAnchor: () =>
          removeWorktree(repo.path, created.path, true, {
            ...localWorktreeGitOptions,
            deleteBranch: !checkoutExistingBranch,
            forceBranchDelete: !checkoutExistingBranch
          })
      })
    }
    throw error
  }
  releaseForgottenWorktreePaths(store, repo, created.path, materializedTaskFolder?.members)
  const worktree = {
    ...mergeWorktree(repo.id, created, meta),
    hostId: meta.hostId ?? getRepoExecutionHostId(repo)
  }
  const metadataResult = args.onMetadataPersisted(worktree)
  const { includeCopyWarning } = await materializeWorktreeContentPaths(
    repo,
    created.path,
    localWorktreeGitOptions,
    timing,
    (materializedTaskFolder?.members ?? [])
      .filter((member) => isTaskFolderNestedMember(created.path, member))
      .map((member) => path.relative(created.path, member.checkoutPath))
  )
  return {
    worktree,
    metadataResult,
    ...(materializedTaskFolder?.staleBaseWarning
      ? { staleBaseWarning: materializedTaskFolder.staleBaseWarning }
      : {}),
    ...(includeCopyWarning ? { includeCopyWarning } : {})
  }
}

/** Repo-configured files a fresh checkout lacks: symlinks, shared directories and .worktreeinclude copies. */
export async function materializeWorktreeContentPaths(
  repo: Repo,
  worktreePath: string,
  localWorktreeGitOptions: LocalGitExecOptions,
  timing: Pick<WorktreeCreateTimingRecorder, 'time'>,
  skipRelativePaths: readonly string[] = []
): Promise<{ includeCopyWarning?: string }> {
  if ((repo.symlinkPaths ?? []).length > 0) {
    await timing.time('create_symlinks', () =>
      createWorktreeLinkedPaths(repo.path, worktreePath, repo.symlinkPaths ?? [])
    )
  }
  // These discoveries are read-only; overlap them, but keep the shared-path
  // mutation ahead of include copies below.
  const [sharedDirectories, worktreeIncludePaths] = await Promise.all([
    timing.time('resolve_shared_directories', () =>
      resolveWorktreeSharedDirectories(repo.path, localWorktreeGitOptions)
    ),
    timing.time('resolve_worktreeinclude', () =>
      resolveWorktreeIncludePaths(repo.path, localWorktreeGitOptions)
    )
  ])
  if (sharedDirectories.length > 0) {
    await timing.time('create_shared_directories', () =>
      createWorktreeSharedPaths(repo.path, worktreePath, sharedDirectories)
    )
  }
  if (worktreeIncludePaths.length === 0) {
    return {}
  }
  const skippedIncludePaths = await timing.time('copy_worktreeinclude', () =>
    createWorktreeCopiedPaths(
      repo.path,
      worktreePath,
      worktreeIncludePaths.filter(
        (entry) =>
          !skipRelativePaths.some(
            (skip) =>
              normalizeWorktreeIncludeRelativePath(entry) ===
                normalizeWorktreeIncludeRelativePath(skip) ||
              normalizeWorktreeIncludeRelativePath(entry)?.startsWith(
                `${normalizeWorktreeIncludeRelativePath(skip)}/`
              ) === true
          )
      )
    )
  )
  const includeCopyWarning = formatWorktreeIncludeCopyWarning(skippedIncludePaths)
  if (includeCopyWarning) {
    console.warn(`[worktree-include] ${includeCopyWarning}`)
  }
  return includeCopyWarning ? { includeCopyWarning } : {}
}
