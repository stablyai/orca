import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { uncodedFailureToastText } from '@/runtime/errors/ipc-error'
import { useAppStore } from '@/store/index'
import {
  getCodexAccountErrorDescription,
  isCodexAccountCancellation
} from './provider-account-action-errors'
import { beginSignInAttempt } from './sign-in-retry-toast'

/** Sign in again with the Accounts settings login for this account; toast failures and keep cancellation silent. */
export async function signInToCodexAccount(accountId: string): Promise<boolean> {
  beginSignInAttempt('codex')
  try {
    await window.api.codexAccounts.reauthenticate({ accountId })
    // Why: the account rows other surfaces read come from settings, which the sign-in rewrote.
    await useAppStore.getState().fetchSettings()
    toast.success(
      translate('auto.components.status.bar.StatusBar.codexSignInSuccess', 'Signed in to Codex')
    )
    return true
  } catch (error) {
    if (!isCodexAccountCancellation(error)) {
      toast.error(
        ...uncodedFailureToastText(
          translate(
            'auto.components.settings.AccountsPane.5bf8764953',
            'Codex account update failed.'
          ),
          getCodexAccountErrorDescription(error)
        )
      )
    }
    return false
  }
}
