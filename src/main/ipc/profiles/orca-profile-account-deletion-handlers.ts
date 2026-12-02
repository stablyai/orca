import { BrowserWindow, ipcMain } from 'electron'
import type {
  AccountDeletionPreviewResult,
  AccountDeletionStartResult
} from '../../../shared/orca-profiles/account-deletion'
import type { OrcaAccountService } from '../../orca-profiles/orca-account-service'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { confirmAccountDeletionInWindow } from './account-deletion-confirmation'

function accountDeletionEmailFromUnknown(args: unknown): string {
  if (typeof args !== 'object' || args === null || !('email' in args)) {
    return ''
  }
  return typeof args.email === 'string' ? args.email.trim() : ''
}

export function registerOrcaProfileAccountDeletionHandlers(
  orcaAccount: Pick<OrcaAccountService, 'accountDeletionPreview' | 'accountDeletionStart'>,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  ipc.handle('orcaProfiles:accountDeletionPreview', (): Promise<AccountDeletionPreviewResult> =>
    orcaAccount.accountDeletionPreview()
  )

  ipc.handle(
    'orcaProfiles:accountDeletionStart',
    async (event, rawArgs: unknown): Promise<AccountDeletionStartResult> => {
      const email = accountDeletionEmailFromUnknown(rawArgs)
      if (!email) {
        return { status: 'failed', error: 'email_mismatch', errorCode: 'email_mismatch' }
      }
      const window = BrowserWindow.fromWebContents(event.sender)
      const confirmed = await confirmAccountDeletionInWindow(window, email)
      if (!confirmed) {
        return { status: 'cancelled' }
      }
      return orcaAccount.accountDeletionStart(email)
    }
  )
}
