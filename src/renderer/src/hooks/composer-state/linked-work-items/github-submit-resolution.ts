import type { ComposerModel } from '../composer-model'

type GitHubSubmitResolutionInput = Pick<
  ComposerModel,
  | 'branchAutoNameRef'
  | 'branchNameOverride'
  | 'folderSourceRepos'
  | 'isProjectGroupTarget'
  | 'lastAutoNameRef'
  | 'linkedWorkItem'
  | 'name'
  | 'selectedRepo'
  | 'selectedRepoGitHubSourceContext'
  | 'selectedRepoIsGit'
  | 'setBaseBranch'
  | 'setBaseBranchNamesWorkspace'
  | 'setBranchNameOverride'
  | 'setBranchNameOverridePreservesNameEdits'
  | 'setCompareBaseRef'
  | 'setForkPushWarning'
  | 'setLinkedGitLabIssue'
  | 'setLinkedGitLabMR'
  | 'setLinkedIssue'
  | 'setLinkedPR'
  | 'setLinkedTaskSourceContext'
  | 'setLinkedWorkItem'
  | 'setName'
  | 'setPushTarget'
  | 'setStartFromResetHint'
  | 'settings'
  | 'smartSourceSelectionRef'
>

import { useCallback, useRef } from 'react'
import { resolveGitHubWorkItemIdentity } from '../../../../../shared/new-workspace/github-work-item-identity'
import { getWorkspaceSourceProvider } from '../../../../../shared/new-workspace/workspace-source'
import { resolveGitHubPrStartPointForRepo } from '@/lib/source-control/review/github-pr-start-point'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  getSmartGitHubSubmitResolution,
  getSmartGitHubSubmitIntent,
  lookupSmartGitHubSubmitItem
} from '@/lib/work-items/github/smart-github-submit'
import { getForkPushWarning } from '../../../../../shared/new-workspace/fork-push-warning'
import { isGitRepoKind } from '../../../../../shared/repository/repo-kind'
import { buildTaskSourceContextFromRepo } from '../../../../../shared/work-items/task-source-context'
import {
  lookupGitHubWorkItemForSource,
  lookupGitHubWorkItemByOwnerRepoForSource
} from '@/lib/work-items/github/github-work-item-source-lookup'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import {
  type PendingSmartGitHubSubmitResolution,
  getGitHubLinkedWorkItemIdentity
} from './source-selection-decisions'

import { getUnresolvedSmartGitHubSubmitMessage } from './github-submit-unresolved-message'
import {
  applyResolvedReviewStartPoint,
  resolveGitHubPrStartPointFields,
  resolvePendingGitLabMrStartPoint,
  toGitHubPrStartPointResolution
} from './gitlab-mr-submit-resolution'

export function useGitHubSubmitResolution(input: GitHubSubmitResolutionInput) {
  const {
    branchAutoNameRef,
    branchNameOverride,
    folderSourceRepos,
    isProjectGroupTarget,
    lastAutoNameRef,
    linkedWorkItem,
    name,
    selectedRepo,
    selectedRepoGitHubSourceContext,
    selectedRepoIsGit,
    setBaseBranch,
    setBaseBranchNamesWorkspace,
    setBranchNameOverride,
    setBranchNameOverridePreservesNameEdits,
    setCompareBaseRef,
    setForkPushWarning,
    setLinkedGitLabIssue,
    setLinkedGitLabMR,
    setLinkedIssue,
    setLinkedPR,
    setLinkedTaskSourceContext,
    setLinkedWorkItem,
    setName,
    setPushTarget,
    setStartFromResetHint,
    smartSourceSelectionRef
  } = input
  const branchNameOverrideRef = useRef(branchNameOverride)
  branchNameOverrideRef.current = branchNameOverride

  const resolvePendingSmartGitHubSubmit =
    useCallback(async (): Promise<PendingSmartGitHubSubmitResolution> => {
      const startPointSetters = {
        setBaseBranch,
        setBaseBranchNamesWorkspace,
        setCompareBaseRef,
        setPushTarget,
        setBranchNameOverride,
        setBranchNameOverridePreservesNameEdits,
        setForkPushWarning
      }
      if (linkedWorkItem) {
        const reviewSelection = smartSourceSelectionRef.current
        if (reviewSelection?.kind === 'gitlab-mr') {
          return resolvePendingGitLabMrStartPoint({
            isProjectGroupTarget,
            linkedWorkItem,
            selectedRepo: selectedRepo ?? null,
            selectedRepoIsGit,
            startPointSelection: reviewSelection,
            getCurrentBranchNameOverride: () => branchNameOverrideRef.current,
            isCurrentSelection: () => smartSourceSelectionRef.current === reviewSelection,
            setters: startPointSetters
          })
        }
        const startPointSelection = reviewSelection?.kind === 'github-pr' ? reviewSelection : null
        const linkedWorkItemIdentity = getGitHubLinkedWorkItemIdentity(linkedWorkItem)
        const startPointIdentity = startPointSelection
          ? resolveGitHubWorkItemIdentity(startPointSelection.item)
          : null
        if (
          !isProjectGroupTarget &&
          linkedWorkItemIdentity?.type === 'pr' &&
          startPointIdentity?.type === 'pr' &&
          getWorkspaceSourceProvider(linkedWorkItem) === 'github' &&
          selectedRepo &&
          selectedRepoIsGit &&
          startPointSelection?.repoId === selectedRepo.id &&
          startPointIdentity.number === linkedWorkItemIdentity.number
        ) {
          const selectedPrStartPoint =
            startPointSelection.resolved ??
            (await resolveGitHubPrStartPointForRepo({
              repoId: selectedRepo.id,
              prNumber: startPointIdentity.number,
              target: ipcOrRuntimeTargetForHostId(getRepoExecutionHostId(selectedRepo)),
              ...resolveGitHubPrStartPointFields(startPointSelection.item)
            }))
          startPointSelection.resolved = selectedPrStartPoint
          const resolution = toGitHubPrStartPointResolution(
            startPointSelection.item,
            selectedPrStartPoint
          )
          if (smartSourceSelectionRef.current === startPointSelection) {
            applyResolvedReviewStartPoint(
              startPointSetters,
              selectedPrStartPoint,
              getForkPushWarning(selectedPrStartPoint)
            )
          }
          return resolution
        }
        return { kind: 'none' }
      }

      const intent = getSmartGitHubSubmitIntent(name)
      if (!intent) {
        return { kind: 'none' }
      }

      const submitSelection = { kind: 'github-submit-lookup', query: name } as const
      smartSourceSelectionRef.current = submitSelection
      const item = isProjectGroupTarget
        ? (
            await Promise.all(
              folderSourceRepos.filter(isGitRepoKind).map((repo) =>
                lookupSmartGitHubSubmitItem({
                  repoPath: repo.path,
                  repoId: repo.id,
                  sourceContext: buildTaskSourceContextFromRepo({
                    provider: 'github',
                    projectId: repo.id,
                    repo
                  }),
                  intent,
                  wakeWslDistro: true,
                  workItem: lookupGitHubWorkItemForSource,
                  workItemByOwnerRepo: lookupGitHubWorkItemByOwnerRepoForSource
                }).catch(() => null)
              )
            )
          )
            .filter((candidate): candidate is GitHubWorkItem => candidate !== null)
            .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))[0]
        : selectedRepo && selectedRepoIsGit
          ? await lookupSmartGitHubSubmitItem({
              repoPath: selectedRepo.path,
              repoId: selectedRepo.id,
              sourceContext: selectedRepoGitHubSourceContext,
              intent,
              wakeWslDistro: true,
              workItem: lookupGitHubWorkItemForSource,
              workItemByOwnerRepo: lookupGitHubWorkItemByOwnerRepoForSource
            })
          : null
      if (!item) {
        throw new Error(
          getUnresolvedSmartGitHubSubmitMessage(
            intent,
            !isProjectGroupTarget && Boolean(selectedRepo) && selectedRepoIsGit
          )
        )
      }

      const itemIdentity = resolveGitHubWorkItemIdentity(item)
      const prStartPoint =
        !isProjectGroupTarget && itemIdentity.type === 'pr' && selectedRepo && selectedRepoIsGit
          ? await resolveGitHubPrStartPointForRepo({
              repoId: selectedRepo.id,
              prNumber: itemIdentity.number,
              target: ipcOrRuntimeTargetForHostId(getRepoExecutionHostId(selectedRepo)),
              ...resolveGitHubPrStartPointFields(item)
            })
          : null
      const resolution: Extract<
        PendingSmartGitHubSubmitResolution,
        { kind: 'pr-start-point' | 'metadata-only' }
      > = prStartPoint
        ? toGitHubPrStartPointResolution(item, prStartPoint)
        : {
            ...getSmartGitHubSubmitResolution(item),
            kind: 'metadata-only'
          }
      if (smartSourceSelectionRef.current !== submitSelection) {
        return resolution
      }
      // Create can beat debounced field commit; apply the resolved item now so the form shows its title.
      setLinkedIssue(
        resolution.linkedIssueNumber !== null ? String(resolution.linkedIssueNumber) : ''
      )
      setLinkedPR(resolution.linkedPR)
      setLinkedGitLabIssue(null)
      setLinkedGitLabMR(null)
      setLinkedWorkItem(resolution.linkedWorkItem)
      setLinkedTaskSourceContext(selectedRepoGitHubSourceContext)
      setName(resolution.workspaceName)
      lastAutoNameRef.current = resolution.workspaceName
      if (prStartPoint) {
        applyResolvedReviewStartPoint(
          startPointSetters,
          prStartPoint,
          getForkPushWarning(prStartPoint)
        )
      } else {
        setBranchNameOverride(undefined)
        setBranchNameOverridePreservesNameEdits(false)
      }
      branchAutoNameRef.current = ''
      setStartFromResetHint(null)
      return resolution
    }, [
      folderSourceRepos,
      isProjectGroupTarget,
      linkedWorkItem,
      name,
      selectedRepo,
      selectedRepoGitHubSourceContext,
      selectedRepoIsGit,
      branchAutoNameRef,
      lastAutoNameRef,
      setBaseBranch,
      setBaseBranchNamesWorkspace,
      setBranchNameOverride,
      setBranchNameOverridePreservesNameEdits,
      setCompareBaseRef,
      setForkPushWarning,
      setLinkedGitLabIssue,
      setLinkedGitLabMR,
      setLinkedIssue,
      setLinkedPR,
      setLinkedTaskSourceContext,
      setLinkedWorkItem,
      setName,
      setPushTarget,
      setStartFromResetHint,
      smartSourceSelectionRef
    ])

  return {
    resolvePendingSmartGitHubSubmit
  }
}
