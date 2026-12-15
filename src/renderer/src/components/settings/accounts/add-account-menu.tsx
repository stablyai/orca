import { BookOpen, ExternalLink, Link, X } from 'lucide-react'
import { openAppHttpLinkFromAnchor } from '@/lib/browser/navigation/app-http-link-open'
import { useTranslate } from '@/i18n/use-translate'
import { AccountRowActionButton } from './provider-account-list'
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

const CODEX_DEVICE_CODE_GUIDE_URL = 'https://orca.dev/docs/cli/reference#account-host-local-runtime'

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
  const addCodex = () => {
    reveal('accounts-codex')
    void runCodexAccountAction('adding', () =>
      trackAccountAddition('codex', accountOwner, () =>
        accountOwner.kind === 'environment'
          ? signInCodexAccountOnHost(accountOwner)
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
    <AddAccountDropdown disabledReason={disabledReason} pending={pending}>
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
        <>
          <DropdownMenuItem onSelect={addCodex}>
            {t('accounts.directory.signInCodex', 'Sign in with Codex')}
          </DropdownMenuItem>
          <DropdownMenuItem asChild>
            <a
              href={CODEX_DEVICE_CODE_GUIDE_URL}
              target="_blank"
              rel="noopener noreferrer"
              onClick={openAppHttpLinkFromAnchor}
            >
              <BookOpen />
              {t('accounts.codex.deviceCodeGuide', 'Device code guide')}
              <ExternalLink className="ml-auto" />
            </a>
          </DropdownMenuItem>
        </>
      ) : (
        <DropdownMenuItem onSelect={() => addClaude(false)}>
          {t('accounts.directory.signInClaude', 'Sign in with Claude')}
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
