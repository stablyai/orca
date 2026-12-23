import type React from 'react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { DelayedLoadingStatus } from '@/components/ui/DelayedLoadingStatus'
import {
  canOfferClaudeSignInLink,
  withCopiedClaudeLink
} from '@/components/settings/accounts/claude/claude-sign-in-link-menu'
import {
  cancelAccountAddition,
  trackAccountAddition,
  useAccountAddition
} from '@/components/settings/accounts/sign-in/account-add-cancel-target'
import { AccountSignInRow } from '@/components/settings/accounts/sign-in/AccountSignInRow'
import { HostAccountSignInPrompt } from '@/components/settings/accounts/sign-in/HostAccountSignInPrompt'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import {
  getClaudeAccountErrorDescription,
  isClaudeAccountCancellation
} from '@/lib/provider-accounts/provider-account-action-errors'
import { displayEmail } from '@/lib/smoke-display'
import { selectClaudeProviderAccount } from '@/runtime/provider-accounts/observations/runtime-provider-account-selection'
import { signInClaudeAccountOnHost } from '@/runtime/provider-accounts/sign-in/runtime-host-account-sign-in-client'
import type { ClaudeRateLimitAccountsState } from '../../../../shared/agent-accounts/managed-account-types'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { QuiboClaudeLogin, QuiboClaudeLoginState } from './use-quibo-claude-login'

function addAccount(target: RuntimeClientTarget): Promise<ClaudeRateLimitAccountsState> {
  const copyLink = canOfferClaudeSignInLink('host')
  return trackAccountAddition(
    'claude',
    target,
    { runtime: 'host', wslDistro: null, label: '' },
    (receive) =>
      target.kind === 'environment'
        ? signInClaudeAccountOnHost(target)
        : withCopiedClaudeLink(
            copyLink,
            window.api.claudeAccounts.add({ runtime: 'host', copyLink }),
            receive
          )
  )
}

export function describeClaudeLogin(login: QuiboClaudeLogin, computer: string, t: Translate) {
  switch (login.kind) {
    case 'checking':
      return t('quibo.shell.engine.checking', 'Checking…')
    case 'unreadable':
      return t(
        'quibo.shell.onboarding.claudeUnreadable',
        'Could not read the accounts of {{computer}}.',
        {
          computer
        }
      )
    case 'signed-in':
      return login.email
        ? t('quibo.shell.onboarding.claudeSignedInAs', 'Signed in as {{email}}', {
            email: displayEmail(login.email)
          })
        : t('quibo.shell.onboarding.claudeSignedIn', 'Signed in')
    case 'expired':
      return login.email
        ? t('quibo.shell.onboarding.claudeExpiredAs', '{{email}} needs to sign in again', {
            email: displayEmail(login.email)
          })
        : t('quibo.shell.onboarding.claudeExpired', 'The account needs to sign in again')
    case 'signed-out':
      return t('quibo.shell.onboarding.claudeSignedOut', 'Not signed in')
    case 'unknown':
      return t(
        'quibo.shell.onboarding.claudeUnknown',
        'No account is chosen in Quibo. Claude Code may have its own login, which Quibo cannot check.'
      )
  }
}

export function QuiboOnboardingClaudeStep({
  target,
  computer,
  claude,
  onOpenAccounts
}: {
  target: RuntimeClientTarget
  computer: string
  claude: QuiboClaudeLoginState
  onOpenAccounts: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const addition = useAccountAddition('claude')
  const { login, accounts, apply, reload } = claude
  const run = async (task: () => Promise<ClaudeRateLimitAccountsState>): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      apply(await task())
    } catch (failure) {
      if (!isClaudeAccountCancellation(failure)) {
        setError(getClaudeAccountErrorDescription(failure))
      }
    }
    setBusy(false)
  }
  const choose = (accountId: string): Promise<ClaudeRateLimitAccountsState> =>
    selectClaudeProviderAccount(target, { accountId, runtime: 'host' })
  const signIn = async (): Promise<ClaudeRateLimitAccountsState> => {
    const added = await addAccount(target)
    // Only a computer with no login switches by itself; elsewhere agents may already use another one.
    return login.kind === 'signed-out' && added.accounts.length === 1
      ? choose(added.accounts[0].id)
      : added
  }
  const choosable = login.kind === 'signed-out' || login.kind === 'unknown'
  return (
    <div className="flex flex-col gap-4">
      <div className="rounded-lg border border-border bg-card px-4 py-3">
        {login.kind === 'checking' ? (
          <DelayedLoadingStatus label={t('quibo.shell.engine.checking', 'Checking…')} />
        ) : (
          <p role="status" className="text-sm break-words">
            {describeClaudeLogin(login, computer, t)}
          </p>
        )}
        {choosable && accounts.length > 0 ? (
          <ul className="mt-3 divide-y divide-border border-t border-border">
            {accounts.map((account) => (
              <li key={account.id} className="flex items-center gap-3 py-2">
                <span className="min-w-0 flex-1 truncate text-[13px]">
                  {displayEmail(account.email)}
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void run(() => choose(account.id))}
                >
                  {t('quibo.shell.onboarding.claudeUse', 'Use this account')}
                </Button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      {addition && target.kind === 'local' && addition.target.kind === 'local' ? (
        canOfferClaudeSignInLink('host') ? (
          <AccountSignInRow
            title={t('accounts.directory.signInClaude', 'Sign in with Claude')}
            url={addition.url}
            onCancel={() =>
              void cancelAccountAddition('claude', () =>
                window.api.claudeAccounts.cancelPendingLogin()
              )
            }
          />
        ) : (
          <div className="flex items-center gap-3 text-xs text-muted-foreground">
            <span role="status" className="flex-1">
              {t('quibo.shell.onboarding.claudeInBrowser', 'Finish signing in in your browser.')}
            </span>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => void window.api.claudeAccounts.cancelPendingLogin()}
            >
              {t('accounts.antigravity.chatCancelSignIn', 'Cancel sign-in')}
            </Button>
          </div>
        )
      ) : null}
      <HostAccountSignInPrompt owner={target} provider="claude" hostLabel={computer} />
      {error ? (
        <p role="alert" className="text-xs break-words text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {choosable && accounts.length === 0 && !addition ? (
          <Button type="button" size="sm" disabled={busy} onClick={() => void run(signIn)}>
            {t('accounts.directory.signInClaude', 'Sign in with Claude')}
          </Button>
        ) : null}
        {login.kind === 'unreadable' ? (
          <Button type="button" size="sm" variant="outline" onClick={reload}>
            {t('quibo.shell.retry', 'Retry')}
          </Button>
        ) : null}
        <Button type="button" size="sm" variant="outline" onClick={onOpenAccounts}>
          {t('quibo.shell.onboarding.manageAccounts', 'Manage accounts')}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        {t(
          'quibo.shell.onboarding.claudeShared',
          'Accounts belong to the computer, so all organisations on {{computer}} share them. Quibo never sees your password.',
          { computer }
        )}
      </p>
    </div>
  )
}
