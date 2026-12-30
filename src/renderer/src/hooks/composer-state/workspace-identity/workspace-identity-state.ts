import type { ComposerGroups } from '../composer-groups'

import { useState, useCallback } from 'react'
import type { CreateWorktreeArgs } from '../../../../../shared/worktree/create-types'
import {
  getWorkspaceSourceProvider,
  isGitLabIssueUrl
} from '../../../../../shared/new-workspace/workspace-source'
import {
  type SmartNameMode,
  isBlockingJiraUrlIntent
} from '../../../../../shared/new-workspace/smart-workspace-source-results'
import type { GitPushTarget } from '../../../../../shared/worktree/types'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { useComposerBaseBranch } from '../workspace-start-point/parent-branch-start-point'
import { isListedParentWorkspace } from '../composer-choices'
import { useRestoredState } from '../workspace-target/use-is-restored-target'

export function useWorkspaceIdentityState(
  groups: Pick<
    ComposerGroups,
    'composerTargetStore' | 'initialTargetState' | 'runtimeTargetSelection' | 'sourceContextState'
  >
) {
  const {
    initialBaseBranchStartPoint,
    initialChoices,
    initialParentWorktreeId,
    initialLinkedWorkItem
  } = groups.composerTargetStore
  const { initialLinearBranchName, linkedWorkItem, linkedWorkItemSeedIdentity, name } =
    groups.sourceContextState
  const { isRestoredStartPoint } = groups.runtimeTargetSelection

  const [linkedIssue, setLinkedIssue] = useState<string>(() => {
    if (linkedWorkItemSeedIdentity?.type === 'issue') {
      return String(linkedWorkItemSeedIdentity.number)
    }
    if (
      initialLinkedWorkItem?.type === 'issue' &&
      getWorkspaceSourceProvider(initialLinkedWorkItem) === 'github'
    ) {
      return String(initialLinkedWorkItem.number)
    }
    return ''
  })

  const [linkedPR, setLinkedPR] = useState<number | null>(() => {
    if (linkedWorkItemSeedIdentity?.type === 'pr') {
      return linkedWorkItemSeedIdentity.number
    }
    if (linkedWorkItemSeedIdentity?.type === 'issue') {
      return null
    }
    return initialLinkedWorkItem?.type === 'pr' ? initialLinkedWorkItem.number : null
  })

  const [linkedGitLabIssue, setLinkedGitLabIssue] = useState<number | null>(() =>
    initialLinkedWorkItem?.type === 'issue' && isGitLabIssueUrl(initialLinkedWorkItem.url)
      ? initialLinkedWorkItem.number
      : null
  )

  const [linkedGitLabMR, setLinkedGitLabMR] = useState<number | null>(() =>
    initialLinkedWorkItem?.type === 'mr' ? initialLinkedWorkItem.number : null
  )

  const { baseBranch, setBaseBranch, parentBranchPrefill } = useComposerBaseBranch(groups)
  // Branch-as-name selections get source pills; checkout-base picks must not hide the typed name.
  const [baseBranchNamesWorkspace, updateBaseBranchNamesWorkspace] = useState(
    !initialBaseBranchStartPoint
  )

  const [compareBaseRef, setCompareBaseRef] = useRestoredState<string | undefined>(
    initialChoices?.compareBaseRef,
    undefined,
    isRestoredStartPoint
  )

  const [branchNameOverride, updateBranchNameOverride] = useRestoredState<string | undefined>(
    initialChoices?.branchNameOverride,
    initialChoices ? undefined : initialLinearBranchName,
    isRestoredStartPoint
  )
  const [branchIntent, setBranchIntent] = useRestoredState<CreateWorktreeArgs['branchIntent']>(
    initialChoices?.branchIntent,
    undefined,
    isRestoredStartPoint
  )
  const setBranchNameOverride = useCallback(
    (value: string | undefined) => {
      setBranchIntent(undefined)
      updateBranchNameOverride(value)
    },
    [setBranchIntent, updateBranchNameOverride]
  )

  const [chosenParentWorktreeId, setParentWorktreeId] = useState<string | null>(
    initialParentWorktreeId ?? null
  )
  const isParentListed = useAppStoreFieldsWhen(
    initialChoices !== undefined &&
      chosenParentWorktreeId !== null &&
      chosenParentWorktreeId === initialParentWorktreeId,
    ['worktreesByRepo'],
    (state) =>
      chosenParentWorktreeId !== null &&
      isListedParentWorkspace(selectWorktreesByRepo(state), chosenParentWorktreeId),
    true
  )
  const parentWorktreeId = isParentListed ? chosenParentWorktreeId : null

  const [branchNameOverridePreservesNameEdits, setBranchNameOverridePreservesNameEdits] =
    useRestoredState<boolean>(
      initialChoices?.branchNameOverridePreservesNameEdits,
      !initialChoices && Boolean(initialLinearBranchName),
      isRestoredStartPoint
    )

  const [smartNameMode, setSmartNameMode] = useState<SmartNameMode>('smart')
  // The name field starts over in its own mode, so a restored branch says it was picked from that list.
  const [restoredBranchName, setRestoredBranchName] = useRestoredState<boolean>(
    initialChoices?.namesBranch,
    false,
    isRestoredStartPoint
  )
  const setBaseBranchNamesWorkspace = useCallback(
    (value: boolean) => {
      setRestoredBranchName(false)
      updateBaseBranchNamesWorkspace(value)
    },
    [setRestoredBranchName]
  )
  const [initialBaseBranch] = useState(baseBranch)
  const branchListNamesBranch =
    smartNameMode === 'branches' || (restoredBranchName && baseBranch === initialBaseBranch)

  // Why: a pasted Jira URL is not a workspace name yet — block create until it resolves to an issue.
  const sourceIntentBlocksCreate = !linkedWorkItem && isBlockingJiraUrlIntent(smartNameMode, name)

  const [reuseEligibleBranch, setReuseEligibleBranch] = useRestoredState<string | null>(
    initialChoices?.reuseEligibleBranch,
    null,
    isRestoredStartPoint
  )

  const [reuseSelectedBranch, setReuseSelectedBranch] = useRestoredState<boolean>(
    initialChoices?.reuseSelectedBranch,
    false,
    isRestoredStartPoint
  )

  const [pushTarget, setPushTarget] = useRestoredState<GitPushTarget | undefined>(
    initialChoices?.pushTarget,
    undefined,
    isRestoredStartPoint
  )

  // Show invalidated checkout-source labels inline so repo-switch resets remain visible.
  const [startFromResetHint, setStartFromResetHint] = useState<string | null>(null)

  // Warn when fork PRs disable maintainer edits, before a rejected push surprises the user.
  const [forkPushWarning, setForkPushWarning] = useRestoredState<string | null>(
    initialChoices?.forkPushWarning,
    null,
    isRestoredStartPoint
  )

  return {
    linkedIssue,
    setLinkedIssue,
    linkedPR,
    setLinkedPR,
    linkedGitLabIssue,
    setLinkedGitLabIssue,
    linkedGitLabMR,
    setLinkedGitLabMR,
    baseBranch,
    setBaseBranch,
    parentBranchPrefill,
    baseBranchNamesWorkspace,
    setBaseBranchNamesWorkspace,
    compareBaseRef,
    setCompareBaseRef,
    branchNameOverride,
    branchIntent,
    setBranchIntent,
    setBranchNameOverride,
    parentWorktreeId,
    chosenParentWorktreeId,
    setParentWorktreeId,
    branchNameOverridePreservesNameEdits,
    setBranchNameOverridePreservesNameEdits,
    smartNameMode,
    setSmartNameMode,
    branchListNamesBranch,
    sourceIntentBlocksCreate,
    reuseEligibleBranch,
    setReuseEligibleBranch,
    reuseSelectedBranch,
    setReuseSelectedBranch,
    pushTarget,
    setPushTarget,
    startFromResetHint,
    setStartFromResetHint,
    forkPushWarning,
    setForkPushWarning
  }
}
