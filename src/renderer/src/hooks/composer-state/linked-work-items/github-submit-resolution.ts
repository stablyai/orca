import type { ComposerGroups } from '../composer-groups'
import { useCallback, useMemo, useState } from 'react'
import { resolveGitHubWorkItemIdentity } from '#shared/new-workspace/github-work-item-identity'
import { getWorkspaceSourceProvider } from '#shared/new-workspace/workspace-source'
import { resolveGitHubPrStartPointForRepo } from '@/lib/source-control/review/github-pr-start-point'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import {
  getSmartGitHubSubmitResolution,
  getSmartGitHubSubmitIntent,
  lookupSmartGitHubSubmitItem,
  type SmartGitHubSubmitIntent
} from '@/lib/work-items/github/smart-github-submit'
import { getForkPushWarning } from '#shared/new-workspace/fork-push-warning'
import { isGitRepoKind } from '#shared/repository/repo-kind'
import type { Repo } from '#shared/repository/repo-types'
import { buildTaskSourceContextFromRepo } from '#shared/work-items/task-source-context'
import {
  lookupGitHubWorkItemForSource,
  lookupGitHubWorkItemByOwnerRepoForSource
} from '@/lib/work-items/github/github-work-item-source-lookup'
import {
  GitHubNumberChoiceNeeded,
  hasNothingLeftToCheck,
  readGroupGitHubLookups,
  type GitHubNumberChoice
} from '@/lib/work-items/github/group-github-number-lookup'
import {
  type PendingSmartGitHubSubmitResolution,
  getGitHubLinkedWorkItemIdentity
} from './source-selection-decisions'

import { resolveGitLabMrSubmit } from './gitlab-submit-resolution'
import { getUnresolvedSmartGitHubSubmitMessage } from './github-submit-unresolved-message'

/** Asks every repo of a group; one without any GitHub, or whose issue is gone, counts as asked. */
async function lookupGroupGitHubItems(
  repos: readonly Repo[],
  intent: SmartGitHubSubmitIntent
): Promise<ReturnType<typeof readGroupGitHubLookups>> {
  const lookups = repos.map((repo) =>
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
    }).catch((error: unknown) => {
      if (hasNothingLeftToCheck(error)) {
        return null
      }
      throw error
    })
  )
  return readGroupGitHubLookups(repos, await Promise.allSettled(lookups))
}

export function useGitHubSubmitResolution(
  groups: Pick<
    ComposerGroups,
    | 'runtimeTargetSelection'
    | 'sourceContextState'
    | 'workspaceIdentityState'
    | 'asyncComposerState'
  >
) {
  const { folderSourceRepos, isProjectGroupTarget, selectedRepo, selectedRepoIsGit } =
    groups.runtimeTargetSelection
  const {
    linkedWorkItem,
    name,
    selectedRepoGitHubSourceContext,
    setLinkedTaskSourceContext,
    setLinkedWorkItem,
    setName
  } = groups.sourceContextState
  const {
    baseBranch,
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
    setPushTarget,
    setStartFromResetHint
  } = groups.workspaceIdentityState
  const { branchAutoNameRef, lastAutoNameRef, smartSourceSelectionRef } = groups.asyncComposerState

  const [numberChoice, setNumberChoice] = useState<GitHubNumberChoice | null>(null)
  const folderRepoIds = folderSourceRepos.map((repo) => repo.id).join('\n')
  const pickedNumberItem = useMemo(() => {
    const item = linkedWorkItem && numberChoice?.items.find(({ url }) => url === linkedWorkItem.url)
    return item ? getSmartGitHubSubmitResolution(item).linkedWorkItem : null
  }, [linkedWorkItem, numberChoice])
  if (
    numberChoice &&
    !pickedNumberItem &&
    (linkedWorkItem || numberChoice.query !== name || numberChoice.repoIds !== folderRepoIds)
  ) {
    setNumberChoice(null)
  }

  const resolvePendingSmartGitHubSubmit =
    useCallback(async (): Promise<PendingSmartGitHubSubmitResolution> => {
      if (linkedWorkItem) {
        const reviewSelection = smartSourceSelectionRef.current
        if (
          linkedWorkItem.type === 'mr' &&
          !isProjectGroupTarget &&
          selectedRepo &&
          selectedRepoIsGit
        ) {
          return resolveGitLabMrSubmit(linkedWorkItem, selectedRepo, reviewSelection, baseBranch)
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
            (await (startPointSelection.pending ??
              resolveGitHubPrStartPointForRepo({
                repoId: selectedRepo.id,
                prNumber: startPointIdentity.number,
                target: ipcOrRuntimeTargetForHostId(getRepoExecutionHostId(selectedRepo)),
                ...(startPointSelection.item.branchName
                  ? { headRefName: startPointSelection.item.branchName }
                  : {}),
                ...(startPointSelection.item.baseRefName
                  ? { baseRefName: startPointSelection.item.baseRefName }
                  : {}),
                ...(startPointSelection.item.isCrossRepository !== undefined
                  ? { isCrossRepository: startPointSelection.item.isCrossRepository }
                  : {})
              })))
          startPointSelection.resolved = selectedPrStartPoint
          const smartGitHubMetadata = getSmartGitHubSubmitResolution(startPointSelection.item)
          const resolution: Exclude<PendingSmartGitHubSubmitResolution, { kind: 'none' }> = {
            ...smartGitHubMetadata,
            kind: 'pr-start-point',
            baseBranch: selectedPrStartPoint.baseBranch,
            ...(selectedPrStartPoint.compareBaseRef
              ? { compareBaseRef: selectedPrStartPoint.compareBaseRef }
              : {}),
            ...(selectedPrStartPoint.pushTarget
              ? { pushTarget: selectedPrStartPoint.pushTarget }
              : {}),
            ...(selectedPrStartPoint.branchNameOverride
              ? { branchNameOverride: selectedPrStartPoint.branchNameOverride }
              : {})
          }
          if (smartSourceSelectionRef.current === startPointSelection) {
            setBaseBranch(selectedPrStartPoint.baseBranch)
            setBaseBranchNamesWorkspace(true)
            setCompareBaseRef(selectedPrStartPoint.compareBaseRef)
            setPushTarget(selectedPrStartPoint.pushTarget)
            if (selectedPrStartPoint.branchNameOverride) {
              setBranchNameOverride(selectedPrStartPoint.branchNameOverride)
              setBranchNameOverridePreservesNameEdits(true)
            } else {
              setBranchNameOverride(undefined)
              setBranchNameOverridePreservesNameEdits(false)
            }
            setForkPushWarning(getForkPushWarning(selectedPrStartPoint))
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
      const { items: groupItems, uncheckedRepos } = await lookupGroupGitHubItems(
        isProjectGroupTarget ? folderSourceRepos.filter(isGitRepoKind) : [],
        intent
      )
      // A bare number names one item per repo, so only the user can say which one it is.
      if (
        intent.kind === 'hash-number' &&
        groupItems.length > 0 &&
        groupItems.length + uncheckedRepos.length > 1
      ) {
        setNumberChoice({
          query: name,
          repoIds: folderRepoIds,
          number: intent.number,
          items: groupItems,
          uncheckedRepoNames: uncheckedRepos.map((repo) => repo.displayName)
        })
        throw new GitHubNumberChoiceNeeded()
      }
      const item = isProjectGroupTarget
        ? groupItems[0]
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
              ...(item.branchName ? { headRefName: item.branchName } : {}),
              ...(item.baseRefName ? { baseRefName: item.baseRefName } : {}),
              ...(item.isCrossRepository !== undefined
                ? { isCrossRepository: item.isCrossRepository }
                : {})
            })
          : null
      const smartGitHubMetadata = getSmartGitHubSubmitResolution(item)
      const resolution: Exclude<PendingSmartGitHubSubmitResolution, { kind: 'none' }> = prStartPoint
        ? {
            ...smartGitHubMetadata,
            kind: 'pr-start-point',
            baseBranch: prStartPoint.baseBranch,
            ...(prStartPoint.compareBaseRef ? { compareBaseRef: prStartPoint.compareBaseRef } : {}),
            ...(prStartPoint.pushTarget ? { pushTarget: prStartPoint.pushTarget } : {}),
            ...(prStartPoint.branchNameOverride
              ? { branchNameOverride: prStartPoint.branchNameOverride }
              : {})
          }
        : {
            ...smartGitHubMetadata,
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
        setBaseBranch(prStartPoint.baseBranch)
        setBaseBranchNamesWorkspace(true)
        setCompareBaseRef(prStartPoint.compareBaseRef)
        setPushTarget(prStartPoint.pushTarget)
        if (prStartPoint.branchNameOverride) {
          setBranchNameOverride(prStartPoint.branchNameOverride)
          setBranchNameOverridePreservesNameEdits(true)
        } else {
          setBranchNameOverride(undefined)
          setBranchNameOverridePreservesNameEdits(false)
        }
        setForkPushWarning(getForkPushWarning(prStartPoint))
      } else {
        setBranchNameOverride(undefined)
        setBranchNameOverridePreservesNameEdits(false)
      }
      branchAutoNameRef.current = ''
      setStartFromResetHint(null)
      return resolution
    }, [
      baseBranch,
      folderRepoIds,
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
    numberChoice: pickedNumberItem ? null : numberChoice,
    /** The answer to the question, as Create saves a number that needs none. */
    pickedNumberItem,
    resolvePendingSmartGitHubSubmit
  }
}
