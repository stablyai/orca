import { isWindowsUserAgent } from '@/app-shell/platform/user-agent-platform'
import { X } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { AccountRowActionButton } from './provider-account-list'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import {
  signInClaudeAccountOnHost,
  signInCodexAccountOnHost
} from '@/runtime/provider-accounts/sign-in/runtime-host-account-sign-in-client'
import { SignInMenuRow } from './sign-in/sign-in-menu-row'
import { copySignInLink } from './sign-in/copy-sign-in-link'
import { AddAccountDropdown } from './add-account-dropdown'
import { canOfferClaudeSignInLink, withCopiedClaudeLink } from './claude/claude-sign-in-link-menu'
import {
  accountAdditionShownInPrompt,
  cancelAccountAddition,
  trackAccountAddition
} from './sign-in/account-add-cancel-target'
import type { AccountsPaneSectionModel } from './accounts-pane-types'

async function addLocalCodex(
  target: Parameters<typeof window.api.codexAccounts.add>[0],
  copyLink: boolean
) {
  const api = window.api.codexAccounts
  if (!copyLink) {
    return api.add(target)
  }
  const unsubscribe = api.onPendingLoginUrlChanged((url) => {
    if (url) {
      unsubscribe()
      void copySignInLink(url)
    }
  })
  try {
    return await api.add({ ...target, copyLink })
  } finally {
    unsubscribe()
  }
}

export function AddAccountMenu({
  model,
  provider,
  reveal
}: {
  model: AccountsPaneSectionModel
  provider: 'claude' | 'codex'
  reveal: (id: string) => void
}) {
  const t = useTranslate()
  const { accountOwner, accountRuntime, runClaudeAccountAction, runCodexAccountAction } = model
  const target = { runtime: accountRuntime.runtime, wslDistro: accountRuntime.wslDistro }
  const action = provider === 'codex' ? model.codexAction : model.claudeAction
  const pending = action === 'adding'
  const unavailable = model.wslCapabilitiesLoading || model.accountRuntimeUnavailable
  const addClaude = (copyLink: boolean) => {
    reveal('accounts-claude')
    void runClaudeAccountAction('adding', () =>
      trackAccountAddition('claude', accountOwner, () =>
        accountOwner.kind === 'environment'
          ? signInClaudeAccountOnHost(accountOwner)
          : withCopiedClaudeLink(copyLink, window.api.claudeAccounts.add({ ...target, copyLink }))
      )
    )
  }
  const addCodex = (copyLink: boolean) => {
    reveal('accounts-codex')
    void runCodexAccountAction('adding', () =>
      trackAccountAddition('codex', accountOwner, () =>
        accountOwner.kind === 'environment'
          ? signInCodexAccountOnHost(accountOwner)
          : addLocalCodex(target, copyLink)
      )
    )
  }
  if (pending && !accountAdditionShownInPrompt(provider, accountOwner)) {
    return (
      <AccountRowActionButton
        className="size-8"
        icon={<X />}
        label={t('auto.components.settings.AccountsPane.dbb9626ed1', 'Cancel')}
        onClick={() =>
          void cancelAccountAddition(provider, () =>
            provider === 'codex'
              ? window.api.codexAccounts.cancelPendingLogin()
              : window.api.claudeAccounts.cancelPendingLogin()
          )
        }
      />
    )
  }
  const add = provider === 'claude' ? addClaude : addCodex
  const copy =
    accountOwner.kind === 'local' &&
    (provider === 'claude'
      ? canOfferClaudeSignInLink(accountRuntime.runtime)
      : accountRuntime.runtime === 'wsl' || !isWindowsUserAgent())
  const disabledReason = unavailable
    ? model.wslCapabilitiesLoading
      ? t('accounts.directory.checkWsl', 'Checking WSL availability…')
      : t('accounts.directory.noWsl', 'WSL is unavailable on this host.')
    : pending
      ? t('accounts.directory.pending', 'Finish or cancel the current sign-in first.')
      : action !== 'idle'
        ? t('accounts.directory.busy', 'Wait for the account update to finish.')
        : undefined
  return (
    <AddAccountDropdown
      provider={getAgentLabel(provider)}
      disabledReason={disabledReason}
      pending={pending}
    >
      {accountOwner.kind === 'environment' && (
        <p className="w-64 max-w-full px-2 py-1.5 text-xs text-muted-foreground">
          {t(
            'accounts.remoteScopeAccountsAddHere',
            'Accounts are saved on {{value0}}. Finish signing in with this device’s browser.',
            { value0: model.accountRuntimeSentenceLabel }
          )}
        </p>
      )}
      <SignInMenuRow
        label={
          provider === 'codex'
            ? t('accounts.directory.signInCodex', 'Sign in with Codex')
            : t('accounts.directory.signInClaude', 'Sign in with Claude')
        }
        onSignIn={() => add(false)}
        onCopy={copy ? () => add(true) : undefined}
      />
    </AddAccountDropdown>
  )
}
