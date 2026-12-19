import type { ComposerModel } from '../composer-model'

type BranchStartPointActionsInput = Pick<
  ComposerModel,
  | 'applyLinkedGitLabWorkItem'
  | 'applyLinkedWorkItem'
  | 'baseBranch'
  | 'baseBranchNamesWorkspace'
  | 'branchAutoNameRef'
  | 'handleRepoChange'
  | 'initialProjectGroupAppliedRef'
  | 'lastAutoNoteRef'
  | 'noteRef'
  | 'setBaseBranch'
  | 'setBaseBranchNamesWorkspace'
  | 'setBranchNameOverride'
  | 'setBranchNameOverridePreservesNameEdits'
  | 'setCompareBaseRef'
  | 'setForkPushWarning'
  | 'setNote'
  | 'setProjectError'
  | 'setSelectedProjectGroupId'
  | 'setPushTarget'
  | 'setReuseEligibleBranch'
  | 'setReuseSelectedBranch'
  | 'setSparseDirectories'
  | 'setSparseEnabled'
  | 'setSparseSelectedPresetId'
  | 'setStartFromResetHint'
  | 'smartSourceSelectionRef'
>

import { useCallback } from 'react'
import type { SparsePreset } from '../../../../../shared/worktree/create-types'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import type { GitPushTarget } from '../../../../../shared/worktree/types'
import { resolveGitHubWorkItemIdentity } from '../../../../../shared/new-workspace/github-work-item-identity'
import type { GitLabWorkItem } from '../../../../../shared/gitlab/gitlab-types'

export function useBranchStartPointActions(input: BranchStartPointActionsInput) {
  const {
    applyLinkedGitLabWorkItem,
    applyLinkedWorkItem,
    baseBranch,
    baseBranchNamesWorkspace,
    branchAutoNameRef,
    handleRepoChange,
    initialProjectGroupAppliedRef,
    lastAutoNoteRef,
    noteRef,
    setBaseBranch,
    setBaseBranchNamesWorkspace,
    setBranchNameOverride,
    setBranchNameOverridePreservesNameEdits,
    setCompareBaseRef,
    setForkPushWarning,
    setNote,
    setProjectError,
    setSelectedProjectGroupId,
    setPushTarget,
    setReuseEligibleBranch,
    setReuseSelectedBranch,
    setSparseDirectories,
    setSparseEnabled,
    setSparseSelectedPresetId,
    setStartFromResetHint,
    smartSourceSelectionRef
  } = input

  const showProjectRequiredError = useCallback((): void => {
    setProjectError('Choose or add a project before creating a workspace.')
    requestAnimationFrame(() => {
      document
        .querySelector<HTMLElement>(
          '[data-contextual-tour-target="workspace-creation-project"] [data-project-combobox-root="true"][role="combobox"]'
        )
        ?.focus()
    })
  }, [setProjectError])

  const handleSparseSelectPreset = useCallback(
    (preset: SparsePreset | null): void => {
      if (preset) {
        setSparseEnabled(true)
        setSparseDirectories(preset.directories.join('\n'))
        setSparseSelectedPresetId(preset.id)
      } else {
        setSparseEnabled(false)
        setSparseDirectories('')
        setSparseSelectedPresetId(null)
      }
    },
    [setSparseDirectories, setSparseEnabled, setSparseSelectedPresetId]
  )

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
      nextCompareBaseRef?: string,
      options: { sourceAlreadyLinked?: boolean } = {}
    ): void => {
      setBaseBranch(nextBaseBranch)
      setBaseBranchNamesWorkspace(true)
      setCompareBaseRef(nextCompareBaseRef)
      setPushTarget(nextPushTarget)
      setBranchNameOverride(nextBranchNameOverride)
      setBranchNameOverridePreservesNameEdits(Boolean(nextBranchNameOverride))
      branchAutoNameRef.current = ''
      setStartFromResetHint(null)
      // Reuse linked-item application for PR auto-name/link state; delayed bases must not replay names already applied by provider picks.
      if (!options.sourceAlreadyLinked) {
        smartSourceSelectionRef.current = null
        applyLinkedWorkItem(item, { preserveBranchNameOverride: Boolean(nextBranchNameOverride) })
      }
      // Replace notes only while empty or still auto-filled; preserve user instructions.
      const identity = resolveGitHubWorkItemIdentity(item)
      if (identity.type === 'pr') {
        const suggestedNote = `PR #${identity.number} — ${item.title}`
        const currentNote = noteRef.current
        if (!currentNote.trim() || currentNote === lastAutoNoteRef.current) {
          setNote(suggestedNote)
          lastAutoNoteRef.current = suggestedNote
        }
      }
    },
    [
      applyLinkedWorkItem,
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
      setStartFromResetHint,
      smartSourceSelectionRef
    ]
  )

  // Use GitLab !N in auto-prefilled notes to identify the provider.
  const handleBaseBranchMrSelect = useCallback(
    (
      nextBaseBranch: string,
      item: GitLabWorkItem,
      nextPushTarget?: GitPushTarget,
      nextBranchNameOverride?: string,
      nextCompareBaseRef?: string,
      options: { sourceAlreadyLinked?: boolean; preserveBranchOverride?: boolean } = {}
    ): void => {
      setBaseBranch(nextBaseBranch)
      setBaseBranchNamesWorkspace(true)
      setCompareBaseRef(nextCompareBaseRef)
      if (!options.preserveBranchOverride) {
        setPushTarget(nextPushTarget)
        setBranchNameOverride(nextBranchNameOverride)
        setBranchNameOverridePreservesNameEdits(Boolean(nextBranchNameOverride))
      }
      branchAutoNameRef.current = ''
      setStartFromResetHint(null)
      if (!options.sourceAlreadyLinked) {
        smartSourceSelectionRef.current = null
        applyLinkedGitLabWorkItem(item, {
          preserveBranchNameOverride:
            options.preserveBranchOverride || Boolean(nextBranchNameOverride)
        })
      }
      if (item.type === 'mr') {
        const suggestedNote = `MR !${item.number} — ${item.title}`
        const currentNote = noteRef.current
        if (!currentNote.trim() || currentNote === lastAutoNoteRef.current) {
          setNote(suggestedNote)
          lastAutoNoteRef.current = suggestedNote
        }
      }
    },
    [
      applyLinkedGitLabWorkItem,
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
      setStartFromResetHint,
      smartSourceSelectionRef
    ]
  )

  const selectAddedProjectRepo = useCallback(
    (nextRepoId: string): void => {
      initialProjectGroupAppliedRef.current = true
      setSelectedProjectGroupId(null)
      setProjectError(null)
      handleRepoChange(nextRepoId)
    },
    [handleRepoChange, initialProjectGroupAppliedRef, setProjectError, setSelectedProjectGroupId]
  )

  return {
    showProjectRequiredError,
    handleSparseSelectPreset,
    handleBaseBranchChange,
    handleBaseBranchPrSelect,
    handleBaseBranchMrSelect,
    selectAddedProjectRepo
  }
}
