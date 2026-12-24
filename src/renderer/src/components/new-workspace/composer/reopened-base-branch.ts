import type { ComposerCardProps } from '@/hooks/useComposerState'
import type { ParentBranchPrefill } from '@/hooks/composer-state/workspace-start-point/parent-branch-start-point'
import type { ComposerModalData } from './composer-modal-data'

/** The base a failed Create hands to Reopen; an untouched parent branch keeps yielding to a host change. */
export function reopenedBaseBranch(
  modalData: ComposerModalData,
  parentBranchPrefill: ParentBranchPrefill | undefined,
  cardProps: Pick<ComposerCardProps, 'baseBranch' | 'smartNameSelection'>
): Pick<ComposerModalData, 'initialBaseBranch' | 'initialBaseBranchStartPoint'> {
  const initialBaseBranch = cardProps.baseBranch
  if (parentBranchPrefill) {
    return { initialBaseBranch, initialBaseBranchStartPoint: 'parent-branch' }
  }
  // A branch or review picked as the source since then owns the base and its pill.
  const sourceOwnsBase = ['branch', 'github-pr', 'gitlab-mr'].includes(
    cardProps.smartNameSelection?.kind ?? ''
  )
  return {
    initialBaseBranch,
    initialBaseBranchStartPoint:
      modalData.initialBaseBranchStartPoint && !sourceOwnsBase ? 'chosen' : undefined
  }
}
