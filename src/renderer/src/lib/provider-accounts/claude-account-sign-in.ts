import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { uncodedFailureToastText } from '@/runtime/errors/ipc-error'
import { useAppStore } from '@/store/index'
import {
  getClaudeAccountErrorDescription,
  isClaudeAccountCancellation
} from './provider-account-action-errors'
import { beginSignInAttempt } from './sign-in-retry-toast'

/** Sign in again via hidden claude auth login in the account folder; toast failures and keep cancellation silent. */
export async function signInToClaudeAccount(accountId: string): Promise<boolean> {
  beginSignInAttempt('claude')
  try {
    await window.api.claudeAccounts.reauthenticate({ accountId })
    // Why: the account rows other surfaces read come from settings, which the sign-in rewrote.
    await useAppStore.getState().fetchSettings()
    return true
  } catch (error) {
    if (!isClaudeAccountCancellation(error)) {
      toast.error(
        ...uncodedFailureToastText(
          translate(
            'auto.components.settings.AccountsPane.2743cdc0af',
            'Claude account update failed.'
          ),
          getClaudeAccountErrorDescription(error)
        )
      )
    }
    return false
  }
}
