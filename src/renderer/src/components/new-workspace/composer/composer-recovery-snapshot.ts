import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type { ComposerCardProps } from '@/hooks/useComposerState'
import type { ComposerModalData } from './composer-modal-data'

/** What Reopen restores after a failed quick create: the typed form and the agent pick. */
export function composerRecoverySnapshot(
  modalData: ComposerModalData,
  cardProps: ComposerCardProps,
  pick: Omit<NonNullable<ComposerModalData['recovery']>, 'note'>,
  agent: TuiAgent | null
): ComposerModalData {
  return {
    ...modalData,
    prefilledName: cardProps.name,
    initialRepoId: cardProps.repoId,
    initialBaseBranch: cardProps.baseBranch,
    initialWorkspaceTarget:
      cardProps.selectedProjectId && cardProps.selectedRepoExecutionHostId
        ? {
            projectId: cardProps.selectedProjectId,
            hostId: cardProps.selectedRepoExecutionHostId,
            projectHostSetupId: cardProps.selectedProjectHostSetupId ?? null
          }
        : modalData.initialWorkspaceTarget,
    linkedWorkItem: cardProps.linkedWorkItem,
    recovery: { ...pick, agent, note: cardProps.note }
  }
}
