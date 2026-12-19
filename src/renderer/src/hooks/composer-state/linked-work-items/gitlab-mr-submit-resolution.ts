import type {
  GitHubPrStartPoint,
  GitLabMrStartPoint,
  GitPushTarget
} from '../../../../../shared/worktree/types'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import {
  getRepoExecutionHostId,
  normalizeExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { deriveExpectedGitLabProjectRef } from '../../../../../shared/gitlab/gitlab-project-ref-provenance'
import { getWorkspaceSourceProvider } from '../../../../../shared/new-workspace/workspace-source'
import { resolveComposerManualBranchNameChange } from '../../../../../shared/new-workspace/composer-branch-selection'
import type { LinkedWorkItemSummary } from '@/lib/workspace/creation/new-workspace'
import { resolveGitLabMrStartPointForRepo } from '@/lib/source-control/review/gitlab-mr-start-point'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { getSmartGitHubSubmitResolution } from '@/lib/work-items/github/smart-github-submit'
import {
  requiresGitLabMrProjectVerification,
  type PendingSmartGitHubSubmitResolution,
  type SmartGitLabMrStartPointSelection
} from './source-selection-decisions'

export function toGitHubPrStartPointResolution(
  item: GitHubWorkItem,
  startPoint: GitHubPrStartPoint
): Extract<PendingSmartGitHubSubmitResolution, { kind: 'pr-start-point' }> {
  return {
    ...getSmartGitHubSubmitResolution(item),
    kind: 'pr-start-point',
    baseBranch: startPoint.baseBranch,
    ...(startPoint.compareBaseRef ? { compareBaseRef: startPoint.compareBaseRef } : {}),
    ...(startPoint.pushTarget ? { pushTarget: startPoint.pushTarget } : {}),
    ...(startPoint.branchNameOverride ? { branchNameOverride: startPoint.branchNameOverride } : {})
  }
}

export function resolveGitHubPrStartPointFields(item: GitHubWorkItem) {
  return {
    ...(item.branchName ? { headRefName: item.branchName } : {}),
    ...(item.baseRefName ? { baseRefName: item.baseRefName } : {}),
    ...(item.isCrossRepository !== undefined ? { isCrossRepository: item.isCrossRepository } : {})
  }
}

export type ReviewStartPointSetters = {
  setBaseBranch: (value: string | undefined) => void
  setBaseBranchNamesWorkspace: (value: boolean) => void
  setCompareBaseRef: (value: string | undefined) => void
  setPushTarget: (value: GitPushTarget | undefined) => void
  setBranchNameOverride: (value: string | undefined) => void
  setBranchNameOverridePreservesNameEdits: (value: boolean) => void
  setForkPushWarning: (value: string | null) => void
}

export function applyResolvedReviewStartPoint(
  setters: ReviewStartPointSetters,
  resolved: {
    baseBranch: string
    compareBaseRef?: string
    pushTarget?: GitPushTarget
    branchNameOverride?: string
  },
  forkPushWarning: string | null
): void {
  setters.setBaseBranch(resolved.baseBranch)
  setters.setBaseBranchNamesWorkspace(true)
  setters.setCompareBaseRef(resolved.compareBaseRef)
  setters.setPushTarget(resolved.pushTarget)
  if (resolved.branchNameOverride) {
    setters.setBranchNameOverride(resolved.branchNameOverride)
    setters.setBranchNameOverridePreservesNameEdits(true)
  } else {
    setters.setBranchNameOverride(undefined)
    setters.setBranchNameOverridePreservesNameEdits(false)
  }
  setters.setForkPushWarning(forkPushWarning)
}

export type ResolvePendingGitLabMrStartPointInput = {
  isProjectGroupTarget: boolean
  linkedWorkItem: LinkedWorkItemSummary
  selectedRepo: Repo | null
  selectedRepoIsGit: boolean
  startPointSelection: SmartGitLabMrStartPointSelection
  getCurrentBranchNameOverride: () => string | undefined
  isCurrentSelection: () => boolean
  setters: ReviewStartPointSetters
}

export async function resolvePendingGitLabMrStartPoint(
  input: ResolvePendingGitLabMrStartPointInput
): Promise<PendingSmartGitHubSubmitResolution> {
  const {
    isProjectGroupTarget,
    linkedWorkItem,
    selectedRepo,
    selectedRepoIsGit,
    startPointSelection,
    getCurrentBranchNameOverride,
    isCurrentSelection,
    setters
  } = input
  if (
    isProjectGroupTarget ||
    linkedWorkItem.type !== 'mr' ||
    startPointSelection.item.type !== 'mr' ||
    getWorkspaceSourceProvider(linkedWorkItem) !== 'gitlab' ||
    !selectedRepo ||
    !selectedRepoIsGit ||
    startPointSelection.repoId !== selectedRepo.id ||
    startPointSelection.item.number !== linkedWorkItem.number
  ) {
    return { kind: 'none' }
  }
  const selectedRepoHostId = normalizeExecutionHostId(getRepoExecutionHostId(selectedRepo))
  const hostForCache =
    startPointSelection.resolvedRepoHostId !== undefined
      ? startPointSelection.resolvedRepoHostId
      : startPointSelection.item.repoHostId !== undefined
        ? normalizeExecutionHostId(startPointSelection.item.repoHostId)
        : undefined
  const ownerChanged = hostForCache !== undefined && hostForCache !== selectedRepoHostId
  const cachedResolved =
    startPointSelection.resolved && !ownerChanged ? startPointSelection.resolved : undefined
  const expectedProjectRef = deriveExpectedGitLabProjectRef(startPointSelection.item)
  const resolved: GitLabMrStartPoint =
    cachedResolved ??
    (await resolveGitLabMrStartPointForRepo({
      repoId: selectedRepo.id,
      mrIid: startPointSelection.item.number,
      target: ipcOrRuntimeTargetForHostId(getRepoExecutionHostId(selectedRepo)),
      ...(startPointSelection.item.branchName
        ? { sourceBranch: startPointSelection.item.branchName }
        : {}),
      ...(startPointSelection.item.baseRefName
        ? { targetBranch: startPointSelection.item.baseRefName }
        : {}),
      ...(startPointSelection.item.isCrossRepository !== undefined
        ? { isCrossRepository: startPointSelection.item.isCrossRepository }
        : {}),
      ...(expectedProjectRef ? { expectedProjectRef } : {}),
      requireProjectRefVerification: requiresGitLabMrProjectVerification(
        startPointSelection.item,
        selectedRepo,
        startPointSelection.retargeted || ownerChanged
      )
    }))
  startPointSelection.resolved = resolved
  startPointSelection.resolvedRepoHostId = selectedRepoHostId
  if (ownerChanged) {
    startPointSelection.retargeted = true
  }
  const rawLiveOverride =
    startPointSelection.branchOverrideEdited === true &&
    'editedBranchNameOverride' in startPointSelection
      ? startPointSelection.editedBranchNameOverride
      : getCurrentBranchNameOverride()
  const trimmedCurrentOverride = rawLiveOverride?.trim() || undefined
  const effective =
    startPointSelection.branchOverrideEdited === true ||
    (trimmedCurrentOverride && trimmedCurrentOverride !== resolved.branchNameOverride)
      ? resolveComposerManualBranchNameChange({
          value: trimmedCurrentOverride,
          pushTarget: resolved.pushTarget,
          forkPushWarning: null
        })
      : {
          branchNameOverride: resolved.branchNameOverride,
          pushTarget: resolved.pushTarget,
          forkPushWarning: null
        }
  if (isCurrentSelection()) {
    applyResolvedReviewStartPoint(
      setters,
      {
        baseBranch: resolved.baseBranch,
        compareBaseRef: resolved.compareBaseRef,
        pushTarget: effective.pushTarget,
        branchNameOverride: effective.branchNameOverride
      },
      effective.forkPushWarning
    )
  }
  return {
    kind: 'gitlab-mr-start-point',
    baseBranch: resolved.baseBranch,
    ...(resolved.compareBaseRef ? { compareBaseRef: resolved.compareBaseRef } : {}),
    ...(effective.pushTarget ? { pushTarget: effective.pushTarget } : {}),
    ...(effective.branchNameOverride ? { branchNameOverride: effective.branchNameOverride } : {})
  }
}
