import { toast } from 'sonner'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'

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
  // Why: one step from an empty composer to a folder workspace — the add action reuses or creates the folder project and reveals its workspace.
  const added = await appStoreActions.addNonGitFolder(path, { runtimeEnvironmentId: null })
  if (!added?.workspaceOpened) {
    return
  }
  const state = useAppStore.getState()
  if (state.activeModal !== 'new-workspace-composer' || state.modalData !== openingModalData) {
    return
  }
  onClose()
}
