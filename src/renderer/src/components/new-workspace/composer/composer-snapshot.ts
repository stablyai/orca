import type { ParentBranchPrefill } from '@/hooks/composer-state/workspace-start-point/parent-branch-start-point'
import type { ComposerCardProps } from '@/hooks/useComposerState'
import type { ComposerModalData } from './composer-modal-data'
import { reopenedBaseBranch } from './reopened-base-branch'

/** Opening data that brings the form back as it is now. */
export function composerSnapshot(
  modalData: ComposerModalData,
  cardProps: ComposerCardProps,
  parentBranchPrefill: ParentBranchPrefill | undefined,
  agent: Omit<NonNullable<ComposerModalData['recovery']>, 'note'>
): ComposerModalData {
  return {
    ...modalData,
    resumed: undefined,
    prefilledName: cardProps.name,
    initialRepoId: cardProps.repoId,
    ...reopenedBaseBranch(modalData, parentBranchPrefill, cardProps),
    initialWorkspaceTarget:
      cardProps.selectedProjectId && cardProps.selectedRepoExecutionHostId
        ? {
            projectId: cardProps.selectedProjectId,
            hostId: cardProps.selectedRepoExecutionHostId,
            projectHostSetupId: cardProps.selectedProjectHostSetupId ?? null
          }
        : modalData.initialWorkspaceTarget,
    linkedWorkItem: cardProps.linkedWorkItem,
    recovery: { ...agent, note: cardProps.note }
  }
}
