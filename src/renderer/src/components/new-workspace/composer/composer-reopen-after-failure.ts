// A create that failed preparing its launch offers to reopen the composer as the user left it.

import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import type { ComposerCardProps } from '@/hooks/useComposerState'
import {
  formatWorkspaceCreateError,
  getWorkspaceCreateErrorToastMessage
} from '@/lib/workspace/creation/workspace-create-error-format'
import type { ComposerModalData } from './composer-modal-data'

type ReopenedCard = Pick<
  ComposerCardProps,
  | 'name'
  | 'repoId'
  | 'baseBranch'
  | 'selectedProjectId'
  | 'selectedRepoExecutionHostId'
  | 'selectedProjectHostSetupId'
  | 'linkedWorkItem'
  | 'note'
>

export function showComposerReopenAfterFailure(
  error: unknown,
  args: {
    modalData: ComposerModalData
    cardProps: ReopenedCard
    recovery: Omit<NonNullable<ComposerModalData['recovery']>, 'note'>
    isSubmissionCancelled: () => boolean
  }
): void {
  const { modalData, cardProps, isSubmissionCancelled } = args
  if (isSubmissionCancelled()) {
    return
  }
  const snapshot = {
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
    recovery: { ...args.recovery, note: cardProps.note }
  }
  toast.error(getWorkspaceCreateErrorToastMessage(formatWorkspaceCreateError(error)), {
    action: {
      label: translate('auto.lib.composerCreateHandoff.reopen', 'Reopen'),
      onClick: () => {
        if (!isSubmissionCancelled() && useAppStore.getState().activeModal === 'none') {
          useAppStore.getState().openModal('new-workspace-composer', snapshot)
        }
      }
    }
  })
}
