import type { ComposerGroups } from '../composer-groups'
import { getProjectGroupingSettings } from '../../../../../shared/project/grouping/project-grouping-settings'

import { sameExecutionHostId } from '@/lib/workspace/creation/project-host-workspace-target-legacy'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { useCallback } from 'react'
import {
  isLinearLinkedWorkItem,
  getLinearLinkedWorkItemBranchName
} from '@/lib/work-items/linear/linear-linked-work-item'
import { translate } from '@/i18n/i18n'
import {
  getWorkspaceSourceRepoChangePlan,
  shouldPreserveWorkspaceSourceOnRepoChange
} from '#shared/new-workspace/workspace-source'
import {
  buildProjectHostSetupOptions,
  getProjectHostSetupSelectionKey,
  type ProjectHostSetupOption,
  type ReadyProjectHostSetupOption
} from '@/lib/workspace/creation/project-host-setup-options'
import { useAppStore } from '@/store/index'
import { getNewWorkspaceDialogEligibleRepos } from '../../../../../shared/new-workspace/new-workspace-dialog-repo'
import { isRepoIdOnSeveralHosts } from './composer-picker-repos'
import { retargetGitHubPrStartPointSelection } from '../composer-decisions'

export function useTargetChangeActions(
  groups: Pick<
    ComposerGroups,
    | 'composerTargetStore'
    | 'initialTargetState'
    | 'runtimeTargetSelection'
    | 'sourceContextState'
    | 'workspaceIdentityState'
    | 'asyncComposerState'
    | 'sparseCheckout'
  >
) {
  const { hostOptions } = groups.composerTargetStore
  const {
    setProjectError,
    setSelectedProjectHostSetupOverrideId,
    setSelectedProjectHostSetupOverrideHostId,
    userSelectedHostRef
  } = groups.initialTargetState
  const {
    folderSourceRepos,
    selectedRepoExecutionHostId,
    moveStartPoint,
    projectHostSetupOptions,
    repoId,
    selectedRepoProjectId
  } = groups.runtimeTargetSelection
  const { linkedWorkItem, setLinkedTaskSourceContext, setLinkedWorkItem, setRepoId } =
    groups.sourceContextState
  const {
    baseBranch,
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
    setReuseEligibleBranch,
    setReuseSelectedBranch,
    setStartFromResetHint
  } = groups.workspaceIdentityState
  const { branchAutoNameRef, clearAutoFilledText, setCreateError, smartSourceSelectionRef } =
    groups.asyncComposerState
  const { reset: resetSparseCheckout } = groups.sparseCheckout

  const handleRepoChange = useCallback(
    (
      value: string,
      options: { preserveStartFrom?: boolean; forceResetStartFrom?: boolean } = {}
    ): void => {
      setProjectError(null)
      if (value === repoId && !options.forceResetStartFrom) {
        if (!options.preserveStartFrom) {
          setSelectedProjectHostSetupOverrideId(null)
          setSelectedProjectHostSetupOverrideHostId(null)
        }
        setRepoId(value)
        return
      }
      setCreateError(null)
      // Retain the previous checkout-source label so repo switches can show what reset.
      let hint: string | null = null
      if (!options.preserveStartFrom) {
        if (linkedWorkItem?.type === 'pr' && baseBranch) {
          hint = translate(
            'auto.hooks.useComposerState.startFromResetHint.pr',
            'was PR #{{number}}',
            { number: linkedWorkItem.number }
          )
        } else if (linkedWorkItem?.type === 'mr' && baseBranch) {
          // Use GitLab’s !N convention in the reset hint.
          hint = translate(
            'auto.hooks.useComposerState.startFromResetHint.mr',
            'was MR !{{number}}',
            { number: linkedWorkItem.number }
          )
        } else if (baseBranch) {
          hint = translate(
            'auto.hooks.useComposerState.startFromResetHint.branch',
            'was {{branch}}',
            { branch: baseBranch }
          )
        }
      }
      const preserveLinearLinkedWorkItem = isLinearLinkedWorkItem(linkedWorkItem)
      const preservedLinearBranchName = preserveLinearLinkedWorkItem
        ? getLinearLinkedWorkItemBranchName(linkedWorkItem)
        : undefined
      setRepoId(value)
      if (!options.preserveStartFrom) {
        setSelectedProjectHostSetupOverrideId(null)
        setSelectedProjectHostSetupOverrideHostId(null)
      }
      // Why: only a GitHub PR re-resolves on the new host; other review bases are kept as before.
      if (options.preserveStartFrom && smartSourceSelectionRef.current?.kind === 'github-pr') {
        smartSourceSelectionRef.current = retargetGitHubPrStartPointSelection(
          smartSourceSelectionRef.current,
          value
        )
        setBaseBranch(undefined)
        setCompareBaseRef(undefined)
        setPushTarget(undefined)
        setBranchNameOverride(undefined)
        setBranchNameOverridePreservesNameEdits(false)
        branchAutoNameRef.current = ''
        setForkPushWarning(null)
      }
      if (!options.preserveStartFrom) {
        const sourceReset = getWorkspaceSourceRepoChangePlan(linkedWorkItem)
        smartSourceSelectionRef.current = null
        if (!sourceReset.preserveLinkedIssueNumber) {
          setLinkedIssue('')
        }
        // Cross-repo `{{issue}}` expansion is blocked at submit/hook preparation so `linkedIssue` stays safe across switches.
        setLinkedPR(null)
        setLinkedGitLabIssue(null)
        setLinkedGitLabMR(null)
        // Keep Jira, Linear, and GitHub issue sources while changing the target repo; PR/MR sources reset.
        if (!sourceReset.preserveLinkedWorkItem) {
          setLinkedWorkItem(null)
          setLinkedTaskSourceContext(null)
        }
        if (sourceReset.clearAutoFilledText) {
          clearAutoFilledText()
        }
      }
      resetSparseCheckout()
      // Clear repo-scoped checkout source to undefined so the new repo supplies its effective base.
      if (!options.preserveStartFrom) {
        setBaseBranch(undefined)
        setCompareBaseRef(undefined)
        setPushTarget(undefined)
        // Why: Linear sources are workspace-scoped, so their canonical branch survives choosing a different implementation repo.
        setBranchNameOverride(preservedLinearBranchName)
        setBranchNameOverridePreservesNameEdits(Boolean(preservedLinearBranchName))
        branchAutoNameRef.current = preservedLinearBranchName ?? ''
        // Clear branch-reuse state on repo switch even when a workspace-scoped Linear override survives (#5181).
        setReuseEligibleBranch(null)
        setReuseSelectedBranch(false)
        setForkPushWarning(null)
        setStartFromResetHint(hint)
      }
    },
    [
      baseBranch,
      linkedWorkItem,
      repoId,
      setRepoId,
      branchAutoNameRef,
      clearAutoFilledText,
      setBaseBranch,
      setBranchNameOverride,
      setBranchNameOverridePreservesNameEdits,
      setCompareBaseRef,
      setCreateError,
      setForkPushWarning,
      setLinkedGitLabIssue,
      setLinkedGitLabMR,
      setLinkedIssue,
      setLinkedPR,
      setLinkedTaskSourceContext,
      setLinkedWorkItem,
      setProjectError,
      setPushTarget,
      setReuseEligibleBranch,
      setReuseSelectedBranch,
      setSelectedProjectHostSetupOverrideId,
      setSelectedProjectHostSetupOverrideHostId,
      resetSparseCheckout,
      setStartFromResetHint,
      smartSourceSelectionRef
    ]
  )

  /** The host decides only where several hosts share the repo id. */
  const handleHostRepoChange = useCallback(
    (value: string, hostId?: ExecutionHostId, forceReset = false): void => {
      const sharedIdHostId =
        hostId &&
        isRepoIdOnSeveralHosts(
          getNewWorkspaceDialogEligibleRepos(useAppStore.getState().repos),
          value
        )
          ? hostId
          : null
      handleRepoChange(value, {
        forceResetStartFrom:
          forceReset ||
          (sharedIdHostId !== null &&
            !sameExecutionHostId(sharedIdHostId, selectedRepoExecutionHostId))
      })
      setRepoId(value, sharedIdHostId)
    },
    [handleRepoChange, selectedRepoExecutionHostId, setRepoId]
  )

  const handleFolderSourceRepoChange = useCallback(
    (value: string): void => {
      if (!folderSourceRepos.some((repo) => repo.id === value)) {
        return
      }
      setCreateError(null)
      setRepoId(value)
      const sourceReset = getWorkspaceSourceRepoChangePlan(linkedWorkItem)
      smartSourceSelectionRef.current = null
      setLinkedWorkItem((current) =>
        current && !shouldPreserveWorkspaceSourceOnRepoChange(current) ? null : current
      )
      if (!sourceReset.preserveLinkedWorkItem) {
        setLinkedTaskSourceContext(null)
      }
      if (sourceReset.clearAutoFilledText) {
        clearAutoFilledText()
      }
      if (!sourceReset.preserveLinkedIssueNumber) {
        setLinkedIssue('')
      }
      setLinkedPR(null)
      setLinkedGitLabIssue(null)
      setLinkedGitLabMR(null)
    },
    [
      clearAutoFilledText,
      folderSourceRepos,
      linkedWorkItem,
      setCreateError,
      setRepoId,
      setLinkedGitLabIssue,
      setLinkedGitLabMR,
      setLinkedIssue,
      setLinkedPR,
      setLinkedTaskSourceContext,
      setLinkedWorkItem,
      smartSourceSelectionRef
    ]
  )

  const handleProjectHostSetupChange = useCallback(
    (setupId: string): void => {
      const matchesSelection = (
        candidate: Pick<ProjectHostSetupOption, 'id' | 'hostId'>
      ): boolean =>
        candidate.id === setupId || getProjectHostSetupSelectionKey(candidate) === setupId
      const option = projectHostSetupOptions.find(matchesSelection)
      // Rebuild new setups through normal eligibility/host/dedupe policy before selecting; raw records can retarget away from the chosen location.
      const target =
        option?.kind === 'ready'
          ? option
          : buildProjectHostSetupOptions({
              projectId: selectedRepoProjectId,
              projectHostSetups: useAppStore.getState().projectHostSetups,
              eligibleRepos: getNewWorkspaceDialogEligibleRepos(useAppStore.getState().repos),
              hosts: hostOptions,
              groupingSettings: getProjectGroupingSettings(useAppStore.getState().settings)
            }).find(
              (candidate): candidate is ReadyProjectHostSetupOption =>
                matchesSelection(candidate) && candidate.kind === 'ready'
            )
      if (!target) {
        return
      }
      // Why: switching run host for the same project must not erase the task/PR source the user is starting from.
      userSelectedHostRef.current = true
      setSelectedProjectHostSetupOverrideId(target.id)
      setSelectedProjectHostSetupOverrideHostId(target.hostId)
      moveStartPoint(target)
      handleRepoChange(target.repoId, {
        preserveStartFrom: true,
        forceResetStartFrom: true
      })
    },
    [
      handleRepoChange,
      hostOptions,
      moveStartPoint,
      projectHostSetupOptions,
      selectedRepoProjectId,
      setSelectedProjectHostSetupOverrideId,
      setSelectedProjectHostSetupOverrideHostId,
      userSelectedHostRef
    ]
  )

  return {
    handleRepoChange,
    handleHostRepoChange,
    handleFolderSourceRepoChange,
    handleProjectHostSetupChange
  }
}
