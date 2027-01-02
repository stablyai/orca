import { linkedReviewNote } from '@/lib/workspace/creation/linked-review-note'
import { ComposerBaseRefPicker } from '../new-workspace/branch-selection/ComposerBaseRefPicker'
import { shouldShowComposerBaseRefPicker } from '../new-workspace/branch-selection/base-ref-picker-visibility'
import type { NewWorkspaceComposerCardProps } from '../new-workspace/composer/new-workspace-composer-card-props'

/** Whether the user chose any of the options; what the project or the linked item filled in is not theirs. */
function changesWorkspaceOptions(props: NewWorkspaceComposerCardProps): boolean {
  const { linkedWorkItem, smartNameSelection } = props
  const note = props.note.trim()
  const filledInNote =
    linkedWorkItem?.type === 'pr' || linkedWorkItem?.type === 'mr'
      ? linkedReviewNote(linkedWorkItem.type, linkedWorkItem.number, linkedWorkItem.title).trim()
      : ''
  // The other sources name the branch themselves, and the options leave it out.
  const asksForBranch =
    !props.canReuseSelectedBranch &&
    (!smartNameSelection ||
      smartNameSelection.kind === 'branch' ||
      smartNameSelection.kind === 'jira')
  return Boolean(
    (note && note !== filledInNote) ||
    props.parentWorktreeId ||
    props.sparseSelectedPresetId ||
    (props.setupConfig &&
      props.setupDecision &&
      !props.shouldWaitForSetupCheck &&
      props.setupDecision !== props.defaultSetupDecision) ||
    (asksForBranch && props.branchNameOverride?.trim())
  )
}

/** What the placement chip shows of a new workspace's own choices. */
export function startPageWorkspaceOptions(
  props: NewWorkspaceComposerCardProps,
  startsThread: boolean
) {
  const { smartNameSelection } = props
  const choosesBase = shouldShowComposerBaseRefPicker({
    selectedRepoIsGit: props.selectedRepoIsGit,
    branchesEnabled: props.branchesEnabled ?? true,
    // The Branch list closes here, so its mode says nothing about the start.
    smartNameMode: 'smart',
    smartNameSelectionKind: smartNameSelection?.kind ?? null
  })
  // A new branch from a picked one starts there; choosing another start drops the pick.
  const basePicker =
    props.onBaseBranchChange &&
    (choosesBase || (props.canReuseSelectedBranch && !props.reuseSelectedBranch)) ? (
      <ComposerBaseRefPicker
        repoId={props.repoId}
        repo={props.selectedRepo}
        baseBranch={props.baseBranch}
        onBaseBranchChange={props.onBaseBranchChange}
        resetHint={null}
        readOnly={props.selectedRepoRequiresConnection}
        row
      />
    ) : null
  const base = choosesBase && props.onBaseBranchChange ? props.baseBranch : undefined
  return {
    open: !startsThread && props.advancedOpen,
    base,
    changed: Boolean(base) || changesWorkspaceOptions(props),
    basePicker
  }
}
