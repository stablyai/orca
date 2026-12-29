import type { ParentBranchPrefill } from '@/hooks/composer-state/workspace-start-point/parent-branch-start-point'
import type { ComposerCardProps } from '@/hooks/useComposerState'
import { getProjectGroupIdFromNewWorkspaceOptionId } from '@/lib/workspace/creation/new-workspace-project-options'
import type { ComposerModalData } from './composer-modal-data'
import { reopenedBaseBranch } from './reopened-base-branch'

/** Opening data that brings the form back as it is now. */
export function composerSnapshot(
  { restoreBrowserFocus: _focus, ...modalData }: ComposerModalData,
  cardProps: ComposerCardProps,
  parentBranchPrefill: ParentBranchPrefill | undefined,
  agent: Omit<NonNullable<ComposerModalData['recovery']>, 'note'>
): ComposerModalData {
  const { selectedProjectId, selectedRepoExecutionHostId } = cardProps
  const groupId = selectedProjectId
    ? getProjectGroupIdFromNewWorkspaceOptionId(selectedProjectId)
    : modalData.initialProjectGroupId
  return {
    ...modalData,
    resumed: undefined,
    prefilledName: cardProps.name,
    initialRepoId: cardProps.repoId,
    initialProjectGroupId: groupId ?? undefined,
    ...reopenedBaseBranch(modalData, parentBranchPrefill, cardProps),
    initialWorkspaceTarget: groupId
      ? undefined
      : selectedProjectId && selectedRepoExecutionHostId
        ? {
            projectId: selectedProjectId,
            hostId: selectedRepoExecutionHostId,
            projectHostSetupId: cardProps.selectedProjectHostSetupId ?? null
          }
        : modalData.initialWorkspaceTarget,
    linkedWorkItem: cardProps.linkedWorkItem,
    recovery: { ...agent, note: cardProps.note }
  }
}
