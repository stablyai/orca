import { toast } from 'sonner'
import type { ComposerCardProps } from '@/hooks/useComposerState'
import { translate } from '@/i18n/i18n'
import {
  formatWorkspaceCreateError,
  getWorkspaceCreateErrorToastMessage
} from '@/lib/workspace/creation/workspace-create-error-format'
import { useAppStore } from '@/store'
import type { ComposerModalData } from './composer/composer-modal-data'

export function composerRecoveryActions(
  modalData: ComposerModalData,
  card: ComposerCardProps,
  recovery: ComposerModalData['recovery'],
  isSubmissionCancelled: () => boolean
) {
  const snapshot: ComposerModalData = {
    ...modalData,
    prefilledName: card.name,
    initialRepoId: card.repoId,
    initialBaseBranch: card.baseBranch,
    initialWorkspaceTarget:
      card.selectedProjectId && card.selectedRepoExecutionHostId
        ? {
            projectId: card.selectedProjectId,
            hostId: card.selectedRepoExecutionHostId,
            projectHostSetupId: card.selectedProjectHostSetupId ?? null
          }
        : modalData.initialWorkspaceTarget,
    linkedWorkItem: card.linkedWorkItem,
    initialGitHubWorkItem:
      modalData.initialGitHubWorkItem?.url === card.linkedWorkItem?.url
        ? modalData.initialGitHubWorkItem
        : undefined,
    recovery
  }
  const reopenComposer = (): void => {
    const store = useAppStore.getState()
    if (!isSubmissionCancelled() && store.activeModal === 'none') {
      store.openModal('new-workspace-composer', snapshot)
    }
  }
  return {
    reopenComposer,
    onLegacyPreparationFailure(error: unknown): void {
      if (isSubmissionCancelled()) {
        return
      }
      toast.error(getWorkspaceCreateErrorToastMessage(formatWorkspaceCreateError(error)), {
        action: {
          label: translate('auto.lib.composerCreateHandoff.reopen', 'Reopen'),
          onClick: reopenComposer
        }
      })
    }
  }
}
