import { dialog, type BrowserWindow } from 'electron'
import { translateMain } from '../../i18n/main-i18n'

/** Native sheet/dialog in main so compromised renderer code cannot start a deletion unattended. */
export async function confirmAccountDeletionInWindow(
  window: BrowserWindow | null,
  email: string
): Promise<boolean> {
  if (!window || window.isDestroyed() || !window.isVisible() || window.isMinimized()) {
    return false
  }
  const { response } = await dialog.showMessageBox(window, {
    type: 'warning',
    buttons: [
      translateMain('settings.deleteAccount.nativeConfirm.confirm', 'Delete account'),
      translateMain('settings.deleteAccount.nativeConfirm.cancel', 'Cancel')
    ],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
    message: translateMain(
      'settings.deleteAccount.nativeConfirm.message',
      'Delete Orca account {{email}}?',
      { email }
    ),
    detail: translateMain(
      'settings.deleteAccount.nativeConfirm.detail',
      'This permanently deletes your Orca cloud account and signs you out on every device. You can’t undo this.'
    )
  })
  return response === 0
}
