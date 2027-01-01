import { linkedReviewNote } from '@/lib/workspace/creation/linked-review-note'
import type { ComposerGroups } from '../composer-groups'
import { useCallback } from 'react'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import type { GitPushTarget } from '#shared/worktree/types'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { resolveGitHubWorkItemIdentity } from '#shared/new-workspace/github-work-item-identity'
import type { GitLabWorkItem } from '#shared/gitlab/gitlab-types'
import { translate } from '@/i18n/i18n'

export function useBranchStartPointActions(
  groups: Pick<
    ComposerGroups,
    | 'initialTargetState'
    | 'runtimeTargetSelection'
    | 'sourceContextState'
    | 'workspaceIdentityState'
    | 'asyncComposerState'
    | 'targetChangeActions'
  >
) {
  const { setProjectError, setSelectedProjectGroupId } = groups.initialTargetState
  const { isProjectGroupTarget, selectedRepo } = groups.runtimeTargetSelection
  const { setNote } = groups.sourceContextState
  const {
    baseBranch,
    baseBranchNamesWorkspace,
    setBaseBranch,
    setBaseBranchNamesWorkspace,
    setBranchNameOverride,
    setBranchNameOverridePreservesNameEdits,
    setCompareBaseRef,
    setForkPushWarning,
    setPushTarget,
    setReuseEligibleBranch,
    setReuseSelectedBranch,
    setStartFromResetHint
  } = groups.workspaceIdentityState
  const { branchAutoNameRef, lastAutoNoteRef, noteRef, smartSourceSelectionRef } =
    groups.asyncComposerState
  const { handleHostRepoChange } = groups.targetChangeActions

  const showProjectRequiredError = useCallback((): void => {
    setProjectError(
      translate(
        'auto.hooks.useComposerState.chooseOrAddProjectBeforeWorkspace',
        'Choose or add a project before creating a workspace.'
      )
    )
    requestAnimationFrame(() => {
      document
        .querySelector<HTMLElement>(
          '[data-contextual-tour-target="workspace-creation-project"] [data-project-combobox-root="true"][role="combobox"]'
        )
        ?.focus()
    })
  }, [setProjectError])

  const handleBaseBranchChange = useCallback(
    (next: string | undefined): void => {
      smartSourceSelectionRef.current = null
      setBaseBranch(next)
      setBaseBranchNamesWorkspace(false)
      setCompareBaseRef(undefined)
      setPushTarget(undefined)
      // Only source-owned refs pin a name that changing the base invalidates.
      if (baseBranch && baseBranchNamesWorkspace) {
        setBranchNameOverride(undefined)
        setBranchNameOverridePreservesNameEdits(false)
        branchAutoNameRef.current = ''
      }
      setReuseEligibleBranch(null)
      setReuseSelectedBranch(false)
      setForkPushWarning(null)
      setStartFromResetHint(null)
    },
    [
      baseBranch,
      baseBranchNamesWorkspace,
      branchAutoNameRef,
      setBaseBranch,
      setBaseBranchNamesWorkspace,
      setBranchNameOverride,
      setBranchNameOverridePreservesNameEdits,
      setCompareBaseRef,
      setForkPushWarning,
      setPushTarget,
      setReuseEligibleBranch,
      setReuseSelectedBranch,
      setStartFromResetHint,
      smartSourceSelectionRef
    ]
  )

  const handleBaseBranchPrSelect = useCallback(
    (
      nextBaseBranch: string,
      item: GitHubWorkItem,
      nextPushTarget?: GitPushTarget,
      nextBranchNameOverride?: string,
      nextCompareBaseRef?: string
    ): void => {
      setBaseBranch(nextBaseBranch)
      setBaseBranchNamesWorkspace(true)
      setCompareBaseRef(nextCompareBaseRef)
      setPushTarget(nextPushTarget)
      setBranchNameOverride(nextBranchNameOverride)
      setBranchNameOverridePreservesNameEdits(Boolean(nextBranchNameOverride))
      branchAutoNameRef.current = ''
      setStartFromResetHint(null)
      // Replace notes only while empty or still auto-filled; preserve user instructions.
      const identity = resolveGitHubWorkItemIdentity(item)
      if (identity.type === 'pr') {
        const suggestedNote = linkedReviewNote('pr', identity.number, item.title)
        const currentNote = noteRef.current
        if (!currentNote.trim() || currentNote === lastAutoNoteRef.current) {
          setNote(suggestedNote)
          lastAutoNoteRef.current = suggestedNote
        }
      }
    },
    [
      branchAutoNameRef,
      lastAutoNoteRef,
      noteRef,
      setBaseBranch,
      setBaseBranchNamesWorkspace,
      setBranchNameOverride,
      setBranchNameOverridePreservesNameEdits,
      setCompareBaseRef,
      setNote,
      setPushTarget,
      setStartFromResetHint
    ]
  )

  // Use GitLab !N in auto-prefilled notes to identify the provider.
  const handleBaseBranchMrSelect = useCallback(
    (
      nextBaseBranch: string,
      item: GitLabWorkItem,
      nextPushTarget?: GitPushTarget,
      nextCompareBaseRef?: string,
      nextBranchNameOverride?: string
    ): void => {
      setBaseBranch(nextBaseBranch)
      setBaseBranchNamesWorkspace(true)
      setCompareBaseRef(nextCompareBaseRef)
      setPushTarget(nextPushTarget)
      branchAutoNameRef.current = ''
      setStartFromResetHint(null)
      setBranchNameOverride(nextBranchNameOverride)
      setBranchNameOverridePreservesNameEdits(Boolean(nextBranchNameOverride))
      if (item.type === 'mr') {
        const suggestedNote = linkedReviewNote('mr', item.number, item.title)
        const currentNote = noteRef.current
        if (!currentNote.trim() || currentNote === lastAutoNoteRef.current) {
          setNote(suggestedNote)
          lastAutoNoteRef.current = suggestedNote
        }
      }
    },
    [
      branchAutoNameRef,
      lastAutoNoteRef,
      noteRef,
      setBaseBranch,
      setBaseBranchNamesWorkspace,
      setBranchNameOverride,
      setBranchNameOverridePreservesNameEdits,
      setCompareBaseRef,
      setNote,
      setPushTarget,
      setStartFromResetHint
    ]
  )

  const selectAddedProjectRepo = useCallback(
    (nextRepoId: string, hostId?: ExecutionHostId): void => {
      setSelectedProjectGroupId(null)
      setProjectError(null)
      // A group, or a project whose host is gone, holds a repo id that can still be a new target.
      handleHostRepoChange(nextRepoId, hostId, isProjectGroupTarget || !selectedRepo)
    },
    [
      handleHostRepoChange,
      isProjectGroupTarget,
      selectedRepo,
      setProjectError,
      setSelectedProjectGroupId
    ]
  )

  return {
    showProjectRequiredError,
    handleBaseBranchChange,
    handleBaseBranchPrSelect,
    handleBaseBranchMrSelect,
    selectAddedProjectRepo
  }
}
