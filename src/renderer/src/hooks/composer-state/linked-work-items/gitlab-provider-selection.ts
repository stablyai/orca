import type { ComposerModel } from '../composer-model'

type GitLabProviderSelectionInput = Pick<
  ComposerModel,
  | 'applyLinkedGitLabWorkItem'
  | 'branchAutoNameRef'
  | 'eligibleRepos'
  | 'handleBaseBranchMrSelect'
  | 'isProjectGroupTarget'
  | 'lastAutoNameRef'
  | 'linkedWorkItem'
  | 'name'
  | 'selectedRepo'
  | 'setBaseBranch'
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
  | 'smartSourceSelectionRef'
>

import { useCallback } from 'react'
import type { GitLabWorkItem } from '../../../../../shared/gitlab/gitlab-types'
import {
  getRepoExecutionHostId,
  normalizeExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { deriveExpectedGitLabProjectRef } from '../../../../../shared/gitlab/gitlab-project-ref-provenance'
import '@/components/sidebar/workspace-creation/folder/folder-workspace-source-repos'
import {
  buildGitLabWorkspaceSource as toGitLabLinkedWorkItem,
  shouldApplyWorkspaceSourceAutoName
} from '../../../../../shared/new-workspace/workspace-source'
import { getLinkedItemDisplayName } from '@/components/sidebar/workspace-creation/folder/folder-workspace-source-selection'
import { runtimeTargetForRepoOwner } from '@/lib/workspace/ownership/repo-runtime-owner'
import { resolveGitLabMrStartPointForRepo } from '@/lib/source-control/review/gitlab-mr-start-point'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import {
  requiresGitLabMrProjectVerification,
  type SmartGitLabMrStartPointSelection
} from './source-selection-decisions'

export function useGitLabProviderSelection(input: GitLabProviderSelectionInput) {
  const {
    applyLinkedGitLabWorkItem,
    branchAutoNameRef,
    eligibleRepos,
    handleBaseBranchMrSelect,
    isProjectGroupTarget,
    lastAutoNameRef,
    linkedWorkItem,
    name,
    selectedRepo,
    setBaseBranch,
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

  // Resolve MR bases through refs/merge-requests/<iid>/head; issues need no base lookup.
  const handleSmartGitLabItemSelect = useCallback(
    (item: GitLabWorkItem): void => {
      smartSourceSelectionRef.current = null
      if (isProjectGroupTarget) {
        const linkedItem = toGitLabLinkedWorkItem(item)
        setLinkedGitLabIssue(item.type === 'issue' ? item.number : null)
        setLinkedGitLabMR(item.type === 'mr' ? item.number : null)
        setLinkedIssue('')
        setLinkedPR(null)
        setLinkedTaskSourceContext(null)
        setLinkedWorkItem(linkedItem)
        const nextName = getLinkedItemDisplayName(linkedItem)
        if (
          nextName &&
          shouldApplyWorkspaceSourceAutoName({
            currentName: name,
            lastAutoName: lastAutoNameRef.current,
            lookupTextIsQuery: !linkedWorkItem
          })
        ) {
          setName(nextName)
          lastAutoNameRef.current = nextName
        }
        return
      }
      applyLinkedGitLabWorkItem(item)
      setStartFromResetHint(null)
      setBranchNameOverride(undefined)
      setBranchNameOverridePreservesNameEdits(false)
      setForkPushWarning(null)
      branchAutoNameRef.current = ''
      // Why: MR metadata can be sourced from one host/account while the workspace is created on another for the same logical project.
      const runRepo = selectedRepo ?? eligibleRepos.find((repo) => repo.id === item.repoId)
      if (item.type !== 'mr' || !runRepo) {
        setCompareBaseRef(undefined)
        return
      }
      setCompareBaseRef(undefined)
      const target = runtimeTargetForRepoOwner({ repos: [runRepo] }, runRepo.id)
      if (!target) {
        setCompareBaseRef(undefined)
        return
      }
      const startPointSelection: SmartGitLabMrStartPointSelection = {
        kind: 'gitlab-mr',
        repoId: runRepo.id,
        item,
        resolvedRepoHostId: normalizeExecutionHostId(getRepoExecutionHostId(runRepo))
      }
      smartSourceSelectionRef.current = startPointSelection
      // Picking an MR to create from is a user act: it may start the repo's stopped WSL distro.
      const expectedProjectRef = deriveExpectedGitLabProjectRef(item)
      void resolveGitLabMrStartPointForRepo({
        repoId: runRepo.id,
        mrIid: item.number,
        target,
        ...(item.branchName ? { sourceBranch: item.branchName } : {}),
        ...(item.baseRefName ? { targetBranch: item.baseRefName } : {}),
        ...(item.isCrossRepository !== undefined
          ? { isCrossRepository: item.isCrossRepository }
          : {}),
        ...(expectedProjectRef ? { expectedProjectRef } : {}),
        requireProjectRefVerification: requiresGitLabMrProjectVerification(item, runRepo)
      })
        .then((result) => {
          if (smartSourceSelectionRef.current !== startPointSelection) {
            return
          }
          startPointSelection.resolved = result
          handleBaseBranchMrSelect(
            result.baseBranch,
            item,
            result.pushTarget,
            result.branchNameOverride,
            result.compareBaseRef,
            {
              sourceAlreadyLinked: true,
              preserveBranchOverride: startPointSelection.branchOverrideEdited === true
            }
          )
        })
        .catch((error: unknown) => {
          if (smartSourceSelectionRef.current !== startPointSelection) {
            return
          }
          startPointSelection.branchOverrideEdited = false
          delete startPointSelection.editedBranchNameOverride
          setBaseBranch(undefined)
          setCompareBaseRef(undefined)
          setPushTarget(undefined)
          setBranchNameOverride(undefined)
          setBranchNameOverridePreservesNameEdits(false)
          toast.error(
            readIpcErrorDetail(error) ??
              translate('auto.hooks.useComposerState.5f3d2c8a1b', 'Failed to resolve MR base.')
          )
        })
    },
    [
      applyLinkedGitLabWorkItem,
      eligibleRepos,
      handleBaseBranchMrSelect,
      isProjectGroupTarget,
      name,
      linkedWorkItem,
      selectedRepo,
      branchAutoNameRef,
      lastAutoNameRef,
      setBaseBranch,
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
    ]
  )

  return {
    handleSmartGitLabItemSelect
  }
}
