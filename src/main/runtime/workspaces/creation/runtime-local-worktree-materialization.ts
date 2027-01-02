import { pickAgentAccountPins } from '#shared/agent-accounts/agent-account-pin'
import { composeWorktreeId } from '#shared/worktree/id'
import type { LocalGitExecOptions } from '../../../git/refs/resolution/repo-default-base-ref'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import type { GitWorktreeInfo, GitPushTarget, Worktree } from '#shared/worktree/types'
import type { Repo } from '#shared/repository/repo-types'
import type { CreateWorktreeArgs } from '#shared/worktree/create-types'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { getWorktreeCreationLayout } from '../../../workspaces/paths/worktree-logic'
import { mergeWorktree } from '../../../workspaces/catalog/worktree-metadata-merge'
import type { RuntimeManagedWorktreeCreateArgs } from './runtime-managed-worktree-create-types'
import type { RemoteTrackingBase } from '../../repositories/runtime-remote-fetch-controller'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { releaseForgottenWorktreePaths } from '../../../workspaces/removal/forgotten-worktree-paths'
import { attributedSparsePresetId } from '../../../workspaces/creation/sparse-preset-attribution'
import { materializeWorktreeContentPaths } from '../../../workspaces/creation/worktree-content-paths'
import { buildCreatedWorktreeMeta } from '../../../workspaces/creation/worktree-create-meta'
import {
  materializeTaskFolderAroundAnchor,
  rollBackMaterializedTaskFolder
} from '../../../workspaces/creation/worktree-create-task-folder'
import type { WorktreeCreateTimingRecorder } from '../../../workspaces/creation/worktree-create-timing'
import { hostWorktreeTargetForRepo } from '../../../persistence/host-qualified-worktree-meta'
import { resolveRuntimeSetupDecision } from './runtime-local-worktree-setup'
import { companionSetupNotRunWarning } from '../task-folder/companion-setup-script'
import type { ProjectMultiMemberWorktreePlan } from '../task-folder/project-worktree-companion-members'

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
  companionSetupWarning?: string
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
  const worktreeId = composeWorktreeId(repo.id, created.path)
  const anchorCheckout = {
    repoPath: repo.path,
    checkoutPath: created.path,
    checkoutExistingBranch,
    gitOptions: localWorktreeGitOptions
  }
  const materializedTaskFolder =
    args.multiMemberPlan && args.taskFolderRootPath
      ? await materializeTaskFolderAroundAnchor(anchorCheckout, {
          plan: args.multiMemberPlan,
          taskRootPath: args.taskFolderRootPath,
          branchName,
          refreshRemoteBase: settings.refreshLocalBaseRefOnWorktreeCreate,
          memberBaseBranches: request.memberBaseBranches
        })
      : null
  const now = Date.now()
  let meta: ReturnType<RuntimeStore['setWorktreeMeta']>
  try {
    meta = timing.timeSync('persist_metadata', () =>
      store.setWorktreeMeta(hostWorktreeTargetForRepo(worktreeId, repo), {
        ...buildCreatedWorktreeMeta({
          request,
          source: 'runtime',
          repo,
          projectHostSetups: store.getProjectHostSetups(),
          settings,
          createdAt: now,
          taskFolder: materializedTaskFolder,
          baseRef: remoteTrackingBase?.ref ?? baseBranch,
          branchName,
          createdBranch: created.branch,
          checkoutExistingBranch,
          pushTarget: configuredPushTarget,
          sparseDirectories,
          sparsePresetId: attributedSparsePresetId(
            () => store.parts.sparsePresets.getSparsePresets(repo.id),
            repo.id,
            request.sparseCheckout?.presetId,
            sparseDirectories
          ),
          displayName: {
            requested: requestedDisplayName,
            kind: displayNameKind,
            fallback: {
              requestedName: effectiveRequestedName,
              sanitizedName: effectiveSanitizedName
            }
          },
          createdWithAgent: effectiveCreatedWithAgent
        }),
        automationProvenance: request.automationProvenance,
        cliProvenance: request.cliProvenance,
        orchestrationProvenance: request.orchestrationProvenance,
        botOwner: request.botOwner,
        creatorProvenance: request.creatorProvenance ?? { kind: 'host' },
        ...(request.comment !== undefined ? { comment: request.comment } : {}),
        ...pickAgentAccountPins(request)
      })
    )
  } catch (error) {
    if (materializedTaskFolder) {
      await rollBackMaterializedTaskFolder(anchorCheckout, materializedTaskFolder)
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
    timing
  )
  // A worker's setup choice is made for it, so its receipt says nothing about linked repositories.
  const forWorker =
    request.orchestrationProvenance ||
    request.lineage?.crossStoreParentInferredFrom === 'orchestration-context'
  const companionSetupWarning =
    materializedTaskFolder && !forWorker
      ? await companionSetupNotRunWarning({
          anchorRepo: repo,
          anchorCheckoutPath: created.path,
          members: materializedTaskFolder.members,
          setupDecision: resolveRuntimeSetupDecision(request),
          store
        })
      : undefined
  return {
    worktree,
    metadataResult,
    ...(materializedTaskFolder?.staleBaseWarning
      ? { staleBaseWarning: materializedTaskFolder.staleBaseWarning }
      : {}),
    ...(companionSetupWarning ? { companionSetupWarning } : {}),
    ...(includeCopyWarning ? { includeCopyWarning } : {})
  }
}
