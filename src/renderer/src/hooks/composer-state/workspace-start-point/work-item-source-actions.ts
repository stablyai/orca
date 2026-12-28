import type { ComposerGroups } from '../composer-groups'
import { useCallback } from 'react'
import { useAppStore } from '@/store/index'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import {
  resolveComposerBranchPick,
  getComposerRepoWorktreeBranches
} from '../../../../../shared/new-workspace/composer-branch-selection'

export function useWorkItemSourceActions(
  groups: Pick<
    ComposerGroups,
    | 'runtimeTargetSelection'
    | 'sourceContextState'
    | 'workspaceIdentityState'
    | 'asyncComposerState'
  >
) {
  const { repoId } = groups.runtimeTargetSelection
  const { name, setName } = groups.sourceContextState
  const {
    reuseEligibleBranch,
    setBaseBranch,
    setBaseBranchNamesWorkspace,
    setBranchNameOverride,
    setBranchIntent,
    setBranchNameOverridePreservesNameEdits,
    setCompareBaseRef,
    setForkPushWarning,
    setPushTarget,
    setReuseEligibleBranch,
    setReuseSelectedBranch,
    setStartFromResetHint
  } = groups.workspaceIdentityState
  const { branchAutoNameRef, lastAutoNameRef, smartSourceSelectionRef } = groups.asyncComposerState

  const handleSmartBranchSelect = useCallback(
    (refName: string, localBranchName: string): void => {
      smartSourceSelectionRef.current = null
      const worktrees = selectWorktreesByRepo(useAppStore.getState())[repoId] ?? []
      const selection = resolveComposerBranchPick({
        refName,
        localBranchName,
        currentName: name,
        lastAutoName: lastAutoNameRef.current,
        worktreeBranches: getComposerRepoWorktreeBranches(worktrees, repoId)
      })
      setBaseBranch(selection.baseBranch)
      setBaseBranchNamesWorkspace(true)
      setCompareBaseRef(undefined)
      setPushTarget(undefined)
      setStartFromResetHint(null)
      setForkPushWarning(null)
      const { reuseEligibleBranch: nextReuseEligibleBranch, defaultReuse } = selection
      setReuseEligibleBranch(nextReuseEligibleBranch)
      setReuseSelectedBranch(defaultReuse)
      setBranchNameOverridePreservesNameEdits(defaultReuse)
      if (selection.name !== undefined && selection.lastAutoName !== undefined) {
        setName(selection.name)
        lastAutoNameRef.current = selection.lastAutoName
        branchAutoNameRef.current = selection.branchNameOverride ? selection.branchAutoName : ''
        setBranchNameOverride(defaultReuse ? (nextReuseEligibleBranch ?? undefined) : undefined)
      } else {
        setBranchNameOverride(defaultReuse ? (nextReuseEligibleBranch ?? undefined) : undefined)
        branchAutoNameRef.current = selection.branchNameOverride ? selection.branchAutoName : ''
      }
      setBranchIntent(defaultReuse ? 'open-existing-v2' : 'create-new')
    },
    [
      name,
      repoId,
      branchAutoNameRef,
      lastAutoNameRef,
      setBaseBranch,
      setBaseBranchNamesWorkspace,
      setBranchNameOverride,
      setBranchIntent,
      setBranchNameOverridePreservesNameEdits,
      setCompareBaseRef,
      setForkPushWarning,
      setName,
      setPushTarget,
      setReuseEligibleBranch,
      setReuseSelectedBranch,
      setStartFromResetHint,
      smartSourceSelectionRef
    ]
  )

  const handleReuseSelectedBranchChange = useCallback(
    (next: boolean): void => {
      if (!reuseEligibleBranch) {
        return
      }
      setReuseSelectedBranch(next)
      // Reuse pins the branch across name edits; opting out restores fresh-branch creation from the ref (#5181).
      setBranchNameOverridePreservesNameEdits(next)
      setBranchNameOverride(next ? reuseEligibleBranch : undefined)
      setBranchIntent(next ? 'open-existing-v2' : 'create-new')
      if (next) {
        branchAutoNameRef.current = reuseEligibleBranch
      }
    },
    [
      reuseEligibleBranch,
      branchAutoNameRef,
      setBranchNameOverride,
      setBranchIntent,
      setBranchNameOverridePreservesNameEdits,
      setReuseSelectedBranch
    ]
  )

  return {
    handleSmartBranchSelect,
    handleReuseSelectedBranchChange
  }
}
