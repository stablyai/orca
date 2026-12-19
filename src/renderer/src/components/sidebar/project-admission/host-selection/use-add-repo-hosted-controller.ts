import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { CompleteGitRepoAdd } from '../completion/use-complete-git-repo-add'
import type { AddRepoDialogEntryRequest } from '../dialog/add-repo-dialog-types'
import { useMemo } from 'react'
import { markOnboardingProjectAdded } from '@/components/onboarding/onboarding-project-checklist'
import { appStoreActions } from '@/store/actions'

/** Nest Add Project in a host surface rather than replacing the store modal. */
export type AddRepoDialogHostedController = {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Direct step or pre-picked folder request initiated from AddProjectMenu. */
  entryRequest?: AddRepoDialogEntryRequest | null
  /** Contextual default host (e.g. the parent dialog's Runs-on host); wins over the focused host. */
  defaultHostId?: ExecutionHostId | null
  /** Select the added Git project instead of navigating to its default checkout. */
  onProjectAdded: (repoId: string) => void | Promise<void>
  onProjectGroupImported?: (groupId: string, hostId?: ExecutionHostId) => boolean | Promise<boolean>
  /** Let the host redirect focus because the opening combobox row may already be unmounted. */
  onCloseAutoFocus?: (event: Event) => void
  /** A pre-picked path can still open nested review or a WSL prompt. */
  onDialogShown?: () => void
}

export type AddRepoDialogProps = {
  hosted?: AddRepoDialogHostedController
}

export function useAddRepoHostedController(hosted: AddRepoDialogHostedController | undefined): {
  closeModal: () => void
  /** Close the composer too when folder/non-Git outcomes navigate outside project selection. */
  closeForFolderHandoff: () => void
  finishProjectAdd: CompleteGitRepoAdd | undefined
} {
  const storeCloseModal = appStoreActions.closeModal
  const hostedOnOpenChange = hosted?.onOpenChange
  const hostedOnProjectAdded = hosted?.onProjectAdded
  const hostedOnProjectGroupImported = hosted?.onProjectGroupImported
  // Closing nested Add Project must leave its parent composer modal open.
  const closeModal = useMemo(
    () => (hostedOnOpenChange ? () => hostedOnOpenChange(false) : storeCloseModal),
    [hostedOnOpenChange, storeCloseModal]
  )
  const finishProjectAdd = useMemo<CompleteGitRepoAdd | undefined>(
    () =>
      hostedOnOpenChange && hostedOnProjectAdded
        ? async (repoId, _source, executionHostId, outcome): Promise<void> => {
            await markOnboardingProjectAdded('addedRepo')
            hostedOnOpenChange(false)
            if (
              outcome?.importedProjectGroupId &&
              (await hostedOnProjectGroupImported?.(
                outcome.importedProjectGroupId,
                executionHostId
              ))
            ) {
              return
            }
            await hostedOnProjectAdded(repoId)
          }
        : undefined,
    [hostedOnOpenChange, hostedOnProjectAdded, hostedOnProjectGroupImported]
  )
  const closeForFolderHandoff = useMemo(
    () =>
      hostedOnOpenChange
        ? () => {
            hostedOnOpenChange(false)
            storeCloseModal()
          }
        : storeCloseModal,
    [hostedOnOpenChange, storeCloseModal]
  )
  return { closeModal, closeForFolderHandoff, finishProjectAdd }
}
