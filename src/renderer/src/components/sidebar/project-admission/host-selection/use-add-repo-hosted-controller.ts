import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { CompleteGitRepoAdd } from '../completion/use-complete-git-repo-add'
import type { AddRepoDialogEntryRequest } from '../dialog/add-repo-dialog-types'
import { useCallback, useMemo } from 'react'
import { useMountedRef } from '@/hooks/useMountedRef'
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
  onProjectAdded: (repoId: string, hostId?: ExecutionHostId) => void | Promise<void>
  /** Settings can configure folders too. Other hosts hand off to the folder workspace. */
  includeFolders?: boolean
  onProjectGroupImported?: (groupId: string) => boolean | Promise<boolean>
  /** Let the host redirect focus because the opening combobox row may already be unmounted. */
  onCloseAutoFocus?: (event: Event) => void
}

export type FolderHandoff = Pick<
  AddRepoDialogHostedController,
  'onProjectAdded' | 'onCloseAutoFocus'
>

export type AddRepoDialogProps = {
  hosted?: AddRepoDialogHostedController
}

export function useAddRepoHostedController(hosted: AddRepoDialogHostedController | undefined): {
  closeModal: () => void
  /** Close the composer too when folder/non-Git outcomes navigate outside project selection. */
  closeForFolderHandoff: () => void
  finishProjectAdd: CompleteGitRepoAdd | undefined
  folderHandoff?: FolderHandoff
  openModal: typeof appStoreActions.openModal
  addRepoPath: typeof appStoreActions.addRepoPath
} {
  const mounted = useMountedRef()
  const folderHandoff = useMemo<FolderHandoff | undefined>(
    () =>
      hosted?.includeFolders
        ? { onProjectAdded: hosted.onProjectAdded, onCloseAutoFocus: hosted.onCloseAutoFocus }
        : undefined,
    [hosted]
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
            await markOnboardingProjectAdded('addedRepo')
            if (!mounted.current) {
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
  // Both the initial scan and a failed Git open can lead to the same folder confirmation.
  const openModal = useCallback<typeof appStoreActions.openModal>(
    (modal, data) => {
      if (mounted.current) {
        appStoreActions.openModal(modal, { ...data, folderHandoff })
      }
    },
    [folderHandoff, mounted]
  )
  const addRepoPath = useCallback<typeof appStoreActions.addRepoPath>(
    (path, kind, options) =>
      appStoreActions.addRepoPath(path, kind, {
        ...options,
        onNonGitFolder: (data) => {
          closeModal()
          openModal('confirm-non-git-folder', data)
        }
      }),
    [closeModal, openModal]
  )
  return {
    closeModal,
    closeForFolderHandoff: folderHandoff ? closeModal : closeForFolderHandoff,
    finishProjectAdd,
    folderHandoff,
    openModal: folderHandoff ? openModal : appStoreActions.openModal,
    addRepoPath: folderHandoff ? addRepoPath : appStoreActions.addRepoPath
  }
}
