import { toast } from 'sonner'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import { translate } from '@/i18n/i18n'

export async function openFolderAsBlankWorkspace(onClose: () => void): Promise<void> {
  // Why: another modal can replace the composer while the picker or add is pending; remember which composer open this belongs to.
  const openingModalData = useAppStore.getState().modalData
  let path: string | null
  try {
    path = await window.api.repos.pickFolder()
  } catch (error) {
    // Why: the combobox call site does not await this handler, so report the picker failure here.
    toast.error(readIpcErrorDetail(error) ?? String(error))
    return
  }
  if (!path) {
    return
  }
  // Why: one step from an empty composer to a folder workspace — the add action reuses or creates the folder project and reveals its workspace. Opening an existing folder must not reset its saved Orca hook approvals.
  const added = await appStoreActions.addNonGitFolder(path, {
    runtimeEnvironmentId: null,
    preserveExistingHookTrust: true
  })
  const activation = added?.workspaceActivation
  if (!activation) {
    return
  }
  if ('refused' in activation) {
    // Why: the other window owns this workspace, so the request only handed navigation to it; keep the composer open so the user can pick again.
    if (activation.refused.reason === 'owned-by-other-window') {
      toast.info(
        translate(
          'auto.components.new.workspace.composer.openFolderAsBlankWorkspace.openedInAnotherWindow',
          'Folder is open in another window'
        ),
        {
          description: translate(
            'auto.components.new.workspace.composer.openFolderAsBlankWorkspace.openedInAnotherWindowDescription',
            'Switch to that window to use {{name}}.',
            { name: added.repo.displayName }
          )
        }
      )
    }
    return
  }
  const state = useAppStore.getState()
  if (state.activeModal !== 'new-workspace-composer' || state.modalData !== openingModalData) {
    return
  }
  onClose()
}
