import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { CompleteGitRepoAdd } from '../completion/use-complete-git-repo-add'
import type { AddRepoDialogEntryRequest, AddRepoDialogStep } from '../dialog/add-repo-dialog-types'
import { useCallback, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react'
import type { AddRepoPathOptions } from '@/store/repos/repo-state'
import { useMountedRef } from '@/hooks/useMountedRef'
import { markOnboardingProjectAdded } from '@/store/onboarding/onboarding-project-checklist'
import { appStoreActions } from '@/store/actions'

/** Nest Add Project in a host surface rather than replacing the store modal. */
export type AddRepoDialogHostedController = {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Direct step or pre-picked folder request initiated from AddProjectMenu. */
  entryRequest?: AddRepoDialogEntryRequest | null
  linkedRepositoryNames?: string
  /** Contextual default host (e.g. the parent dialog's Runs-on host); wins over the focused host. */
  defaultHostId?: ExecutionHostId | null
  /** Select the added Git project instead of navigating to its default checkout. */
  onProjectAdded: (repoId: string, hostId?: ExecutionHostId) => void | Promise<void>
  /** Select folder projects without navigating to their default workspace. */
  folderHandoff?: FolderHandoff
  renderPending?: (label: string) => ReactNode
  onProjectGroupImported?: (groupId: string) => boolean | Promise<boolean>
  /** Let the host redirect focus because the opening combobox row may already be unmounted. */
  onCloseAutoFocus?: (event: Event) => void
}

export type FolderHandoff = Pick<
  AddRepoDialogHostedController,
  'onProjectAdded' | 'onCloseAutoFocus'
> & {
  onPendingChange: (pending: boolean) => void
  /** A host in the app modal slot must show the confirmation inside its own dialog. */
  openConfirmation?: (data: Record<string, unknown>) => void
}

export function openFolderConfirmation(
  folderHandoff: FolderHandoff | undefined,
  data: Record<string, unknown>
): void {
  const modalData = { ...data, folderHandoff }
  if (folderHandoff?.openConfirmation) {
    folderHandoff.openConfirmation(modalData)
  } else {
    appStoreActions.openModal('confirm-non-git-folder', modalData)
  }
}

export type FolderConfirmation = (isCurrent: () => boolean) => AddRepoPathOptions['onNonGitFolder']

export type AddRepoDialogProps = {
  hosted?: AddRepoDialogHostedController
}

export function useAddRepoHostedController(
  hosted: AddRepoDialogHostedController | undefined,
  selectedHostId: ExecutionHostId | null,
  step: AddRepoDialogStep
): {
  closeModal: () => void
  /** Close the parent only if the folder will be activated outside it. */
  closeForFolderHandoff: (repo?: Repo) => void
  finishProjectAdd: CompleteGitRepoAdd | undefined
  cancelPendingCompletion: () => void
  folderHandoff?: FolderHandoff
  openModal: typeof appStoreActions.openModal
  folderConfirmation: FolderConfirmation
} {
  const mounted = useMountedRef()
  const folderHandoff = hosted?.folderHandoff
  // A host round trip or a new step can supersede the add while onboarding is saved.
  const completionGen = useRef(0)
  useLayoutEffect(
    () => () => {
      completionGen.current++
    },
    [selectedHostId, step, hosted?.open]
  )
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
            const gen = ++completionGen.current
            await markOnboardingProjectAdded('addedRepo')
            if (!mounted.current || gen !== completionGen.current) {
              return
            }
            hostedOnOpenChange(false)
            if (
              outcome?.importedProjectGroupId &&
              (await hostedOnProjectGroupImported?.(outcome.importedProjectGroupId))
            ) {
              return
            }
            await hostedOnProjectAdded(repoId, executionHostId)
          }
        : undefined,
    [hostedOnOpenChange, hostedOnProjectAdded, hostedOnProjectGroupImported, mounted]
  )
  const closeForFolderHandoff = useCallback(
    (repo?: Repo) => {
      closeModal()
      if (hostedOnOpenChange && !folderHandoff) {
        storeCloseModal()
      }
      if (repo) {
        void folderHandoff?.onProjectAdded(repo.id, getRepoExecutionHostId(repo))
      }
    },
    [closeModal, hostedOnOpenChange, folderHandoff, storeCloseModal]
  )
  // Both the initial scan and a failed Git open can lead to the same folder confirmation.
  const openModal = useCallback<typeof appStoreActions.openModal>(
    (modal, data) => {
      if (!mounted.current) {
        return
      }
      if (modal === 'confirm-non-git-folder') {
        openFolderConfirmation(folderHandoff, data ?? {})
      } else {
        appStoreActions.openModal(modal, data)
      }
    },
    [folderHandoff, mounted]
  )
  const folderConfirmation = useCallback<FolderConfirmation>(
    (isCurrent) => {
      if (!folderHandoff) {
        return undefined
      }
      return (data) => {
        if (mounted.current && isCurrent()) {
          closeModal()
          openModal('confirm-non-git-folder', data)
        }
      }
    },
    [closeModal, folderHandoff, mounted, openModal]
  )
  return {
    closeModal,
    closeForFolderHandoff,
    finishProjectAdd,
    cancelPendingCompletion() {
      completionGen.current++
    },
    folderHandoff,
    openModal: folderHandoff ? openModal : appStoreActions.openModal,
    folderConfirmation
  }
}
