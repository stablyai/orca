// Selecting a saved Antigravity account takes effect at once: new chats use it, and running ones
// move at their next message. The toast says which account that is, wherever Settings is shown.

import { antigravitySwitchedAccountId } from '#shared/agent-accounts/antigravity/antigravity-cli-login'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { hostRpcErrorText } from '@/lib/host-copy/host-copy-text'
import type { AntigravityAccountState } from '../../../../shared/agent-accounts/antigravity/antigravity-account-types'
import { ANTIGRAVITY_NATIVE_ACCOUNT_CHANGED } from '../../../../shared/agent-accounts/antigravity/antigravity-launch-messages'
import { cliLoginLabel } from '#shared/agent-accounts/cli-login-label'
import { getOptionalEmailAccountInlineLabel } from '../../../../shared/agent-accounts/managed-account-display-names'
import type { AntigravityTerminalAccountNotice } from '../../../../shared/agent-session/lifecycle/agent-session-resume'

/** `chats`: the host's own accounts, which its chats follow (a WSL distro's run none). */
export function announceAntigravityAccountSwitch(
  state: AntigravityAccountState,
  requested: string | null,
  chats = true
): void {
  const accountId = antigravitySwitchedAccountId(state, requested)
  const account = state.accounts.find((entry) => entry.id === accountId)
  toast.success(
    translate('accounts.antigravity.switched', 'Switched to {{account}}', {
      account: account
        ? getOptionalEmailAccountInlineLabel(
            account,
            account.subject ?? translate('accounts.antigravity.saved', 'Saved Google account')
          )
        : accountId === null
          ? cliLoginLabel('antigravity', translate)
          : translate('accounts.antigravity.saved', 'Saved Google account')
    }),
    chats
      ? {
          description: translate(
            'accounts.antigravity.switchedDescription',
            'New chats use it now. Chats running a turn switch at their next message.'
          )
        }
      : undefined
  )
}

export function announceAntigravityAccountSwitchFailure(cause: unknown): void {
  const reason = cause instanceof Error && cause.message ? hostRpcErrorText(cause) : undefined
  toast.error(
    translate('accounts.antigravity.switchFailedToast', 'Antigravity account update failed.'),
    reason ? { description: reason } : undefined
  )
}

const TERMINAL_FALLBACK_TOAST_ID = 'antigravity-terminal-account-fallback'

/** Non-blocking notice when a terminal agy launched on its current login instead of the selected account. */
export function announceAntigravityTerminalAccountFallback(
  notice: AntigravityTerminalAccountNotice
): void {
  const selected =
    notice.selectedAccount ??
    translate('accounts.antigravity.selectedAccount', 'the selected account')
  const reason =
    notice.reason === ANTIGRAVITY_NATIVE_ACCOUNT_CHANGED
      ? translate(
          'components.native-chat.notices.antigravityNativeAccountChanged',
          ANTIGRAVITY_NATIVE_ACCOUNT_CHANGED
        )
      : notice.reason
  const title = notice.actualAccount
    ? translate(
        'accounts.antigravity.terminalAccountFallbackActual',
        'Antigravity opened on {{account}}',
        { account: notice.actualAccount }
      )
    : translate(
        'accounts.antigravity.terminalAccountFallbackCurrent',
        'Antigravity opened without switching accounts'
      )
  toast.info(title, {
    id: TERMINAL_FALLBACK_TOAST_ID,
    description: translate(
      'accounts.antigravity.terminalAccountFallbackDescription',
      "Couldn't use {{selected}}: {{reason}}",
      { selected, reason }
    )
  })
}
