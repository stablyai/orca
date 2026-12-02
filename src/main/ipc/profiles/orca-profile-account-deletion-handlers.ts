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
  orcaAccount: Pick<
    OrcaAccountService,
    'getAuthStatus' | 'accountDeletionPreview' | 'accountDeletionStart'
  >,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  ipc.handle('orcaProfiles:accountDeletionPreview', (): Promise<AccountDeletionPreviewResult> =>
    orcaAccount.accountDeletionPreview()
  )

  ipc.handle(
    'orcaProfiles:accountDeletionStart',
    async (event, rawArgs: unknown): Promise<AccountDeletionStartResult> => {
      const submittedEmail = accountDeletionEmailFromUnknown(rawArgs)
      if (!submittedEmail) {
        return { status: 'failed', error: 'email_mismatch', errorCode: 'email_mismatch' }
      }
      // Show and submit only the signed-in account's own address; never let renderer text spoof the consent prompt.
      const signedInEmail = orcaAccount.getAuthStatus().cloud?.email?.trim()
      if (!signedInEmail) {
        return { status: 'failed', error: 'reconnect_required', errorCode: 'reconnect_required' }
      }
      if (submittedEmail.toLowerCase() !== signedInEmail.toLowerCase()) {
        return { status: 'failed', error: 'email_mismatch', errorCode: 'email_mismatch' }
      }
      const window = BrowserWindow.fromWebContents(event.sender)
      const confirmed = await confirmAccountDeletionInWindow(window, signedInEmail)
      if (!confirmed) {
        return { status: 'cancelled' }
      }
      return orcaAccount.accountDeletionStart(signedInEmail)
    }
  )
}
