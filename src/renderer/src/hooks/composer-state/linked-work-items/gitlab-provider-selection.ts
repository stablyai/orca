import type { ComposerGroups } from '../composer-groups'
import { useCallback } from 'react'
import type { GitLabWorkItem } from '../../../../../shared/gitlab/gitlab-types'
import {
  buildGitLabWorkspaceSource as toGitLabLinkedWorkItem,
  shouldApplyWorkspaceSourceAutoName
} from '../../../../../shared/new-workspace/workspace-source'
import { getLinkedItemDisplayName } from '@/lib/workspace/creation/folder/folder-workspace-source-selection'
import { runtimeTargetForRepoOwner } from '@/lib/workspace/ownership/repo-runtime-owner'
import { resolveGitLabMrStartPointForRepo } from '@/lib/source-control/review/gitlab-mr-start-point'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import type { SmartGitLabMrStartPointSelection } from './source-selection-decisions'

export function useGitLabProviderSelection(
  groups: Pick<
    ComposerGroups,
    | 'composerTargetStore'
    | 'runtimeTargetSelection'
    | 'sourceContextState'
    | 'workspaceIdentityState'
    | 'asyncComposerState'
    | 'sourceIdentityActions'
    | 'branchStartPointActions'
  >
) {
  const { eligibleRepos } = groups.composerTargetStore
  const { isProjectGroupTarget, selectedRepo } = groups.runtimeTargetSelection
  const { linkedWorkItem, name, setLinkedTaskSourceContext, setLinkedWorkItem, setName } =
    groups.sourceContextState
  const {
    baseBranchNamesWorkspace,
    setBaseBranch,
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
  const { applyLinkedGitLabWorkItem } = groups.sourceIdentityActions
  const { handleBaseBranchMrSelect } = groups.branchStartPointActions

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
      // Why: MR metadata can be sourced from one host/account while the workspace is created on another for the same logical project.
      const runRepo = selectedRepo ?? eligibleRepos.find((repo) => repo.id === item.repoId)
      applyLinkedGitLabWorkItem(item, runRepo)
      setStartFromResetHint(null)
      setBranchNameOverride(undefined)
      setBranchNameOverridePreservesNameEdits(false)
      setForkPushWarning(null)
      branchAutoNameRef.current = ''
      if (item.type !== 'mr' || !runRepo) {
        if (item.type === 'mr' || baseBranchNamesWorkspace) {
          setBaseBranch(undefined)
        }
        setCompareBaseRef(undefined)
        setPushTarget(undefined)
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
        item
      }
      smartSourceSelectionRef.current = startPointSelection
      const resolveMrBase = resolveGitLabMrStartPointForRepo({
        repoId: runRepo.id,
        target,
        mr: item
      })
      startPointSelection.pending = resolveMrBase
      void resolveMrBase
        .then((result) => {
          if (smartSourceSelectionRef.current !== startPointSelection) {
            return
          }
          handleBaseBranchMrSelect(
            result.baseBranch,
            item,
            result.pushTarget,
            result.compareBaseRef,
            result.branchNameOverride,
            { sourceAlreadyLinked: true }
          )
        })
        .catch((error: unknown) => {
          if (smartSourceSelectionRef.current !== startPointSelection) {
            return
          }
          startPointSelection.pending = undefined
          setBaseBranch(undefined)
          setCompareBaseRef(undefined)
          setPushTarget(undefined)
          toast.error(
            readIpcErrorDetail(error) ??
              translate('auto.hooks.useComposerState.5f3d2c8a1b', 'Failed to resolve MR base.')
          )
        })
    },
    [
      applyLinkedGitLabWorkItem,
      baseBranchNamesWorkspace,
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
