import { ExternalLink, Link, X } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { useRuntimeEnvironmentCapability } from '@/runtime/rpc/compatibility/use-runtime-environment-capability'
import { CODEX_BROWSER_SIGN_IN_RUNTIME_CAPABILITY } from '../../../../../shared/remote-runtime/protocol/account-runtime-capabilities'
import { AccountRowActionButton } from './provider-account-list'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import {
  signInClaudeAccountOnHost,
  signInCodexAccountOnHost
} from '@/runtime/provider-accounts/sign-in/runtime-host-account-sign-in-client'
import { DropdownMenuItem } from '../../ui/dropdown-menu'
import { AddAccountDropdown } from './add-account-dropdown'
import { canOfferClaudeSignInLink, withCopiedClaudeLink } from './claude/claude-sign-in-link-menu'
import {
  accountAdditionShownInPrompt,
  cancelAccountAddition,
  trackAccountAddition
} from './sign-in/account-add-cancel-target'
import type { AccountsPaneSectionModel } from './accounts-pane-types'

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
  const canUseCodexBrowser = useRuntimeEnvironmentCapability(
    provider === 'codex' &&
      accountOwner.kind === 'environment' &&
      !isPairedWebClientWindow() &&
      window.api.oauthLoopback
      ? accountOwner.environmentId
      : null,
    CODEX_BROWSER_SIGN_IN_RUNTIME_CAPABILITY
  )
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
  const addCodex = (codexBrowser?: true) => {
    reveal('accounts-codex')
    void runCodexAccountAction('adding', () =>
      trackAccountAddition('codex', accountOwner, () =>
        accountOwner.kind === 'environment'
          ? signInCodexAccountOnHost(accountOwner, { codexBrowser })
          : window.api.codexAccounts.add(target)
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
  const copy =
    provider === 'claude' &&
    accountOwner.kind === 'local' &&
    canOfferClaudeSignInLink(accountRuntime.runtime)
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
      {(accountOwner.kind === 'environment' || provider === 'codex') && (
        <p className="w-64 max-w-full px-2 py-1.5 text-xs text-muted-foreground">
          {accountOwner.kind === 'environment'
            ? t(
                'accounts.remoteScopeAccountsAddHere',
                'Showing accounts managed by {{value0}}. New accounts sign in there; you finish in this device’s browser.',
                { value0: model.accountRuntimeSentenceLabel }
              )
            : t(
                'auto.components.settings.AccountsPane.340d6f7a85',
                'Each account keeps its own local sign-in context in Orca. Account auth stays on this device.'
              )}
        </p>
      )}
      {provider === 'codex' ? (
        <DropdownMenuItem onSelect={() => addCodex()}>
          {canUseCodexBrowser
            ? t('accounts.directory.signInCodexDevice', 'Sign in with a device code')
            : t('accounts.directory.signInCodex', 'Sign in with Codex')}
        </DropdownMenuItem>
      ) : (
        <DropdownMenuItem onSelect={() => addClaude(false)}>
          {t('accounts.directory.signInClaude', 'Sign in with Claude')}
        </DropdownMenuItem>
      )}
      {canUseCodexBrowser && (
        <DropdownMenuItem onSelect={() => addCodex(true)}>
          <ExternalLink />
          {t('accounts.directory.signInCodexBrowser', 'Sign in via browser')}
        </DropdownMenuItem>
      )}
      {copy && (
        <DropdownMenuItem onSelect={() => addClaude(true)}>
          <Link />
          {t('accounts.directory.copyClaude', 'Copy Claude sign-in link')}
        </DropdownMenuItem>
      )}
    </AddAccountDropdown>
  )
}
