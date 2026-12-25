import { ipcMain } from 'electron'
import {
  typedEmailMatchesAccount,
  type AccountDeletionPreviewResult,
  type DesktopAccountDeletionStartResult
} from '../../../shared/orca-profiles/account-deletion'
import type { OrcaAccountService } from '../../orca-profiles/orca-account-service'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { isFullTrustUIRendererMainFrame } from '../ui'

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
  ipc.handle(
    'orcaProfiles:accountDeletionPreview',
    async (event): Promise<AccountDeletionPreviewResult> => {
      if (!isFullTrustUIRendererMainFrame(event)) {
        return { status: 'failed', error: 'unauthorized_sender' }
      }
      return orcaAccount.accountDeletionPreview()
    }
  )

  ipc.handle(
    'orcaProfiles:accountDeletionStart',
    async (event, rawArgs: unknown): Promise<DesktopAccountDeletionStartResult> => {
      if (!isFullTrustUIRendererMainFrame(event)) {
        return {
          status: 'failed',
          error: 'unauthorized_sender',
          errorCode: 'unauthorized_sender'
        }
      }
      const submittedEmail = accountDeletionEmailFromUnknown(rawArgs)
      if (!submittedEmail) {
        return { status: 'failed', error: 'email_mismatch', errorCode: 'email_mismatch' }
      }
      // Bind deletion start to the signed-in account's own address and userId.
      const cloud = orcaAccount.getAuthStatus().cloud
      const signedInEmail = cloud?.email?.trim()
      const expectedUserId = cloud?.userId?.trim()
      if (!signedInEmail || !expectedUserId) {
        return { status: 'failed', error: 'reconnect_required', errorCode: 'reconnect_required' }
      }
      if (!typedEmailMatchesAccount(submittedEmail, signedInEmail)) {
        return { status: 'failed', error: 'email_mismatch', errorCode: 'email_mismatch' }
      }
      return orcaAccount.accountDeletionStart(signedInEmail, expectedUserId)
    }
  )
}
