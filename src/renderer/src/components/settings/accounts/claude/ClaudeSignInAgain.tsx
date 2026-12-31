import type { ClaudeRateLimitAccountsState } from '#shared/agent-accounts/managed-account-types'
import { getObservedAccountUsage } from '#shared/agent-usage/rate-limits/account-usage-observations'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { readingNeedsSignIn } from '#shared/agent-usage/rate-limits/usage-sign-out'
import type { Translate } from '@/i18n/use-translate'
import { signInClaudeAccountOnHost } from '@/runtime/provider-accounts/sign-in/runtime-host-account-sign-in-client'
import { getProviderAccountRuntime } from '@/components/provider-accounts/provider-account-visibility'
import { SignInAgainButton, type AccountProblem } from '../AccountProblem'
import type { AccountsPaneSectionModel } from '../accounts-pane-types'
import { claudeAccountRowCopy } from './claude-account-row-copy'
import { withCopiedClaudeLink } from './claude-sign-in-link-menu'

type ClaudeAccount = ClaudeRateLimitAccountsState['accounts'][number]

/** An account's usage, without a sign-in error from before its last sign-in. Other failures can keep
 *  older numbers and their time, so they stay. */
export function claudeAccountReading(
  account: Parameters<typeof getProviderAccountRuntime>[0] &
    Pick<ClaudeAccount, 'id' | 'lastAuthenticatedAt'>,
  { claudeAccountUsage }: Pick<AccountsPaneSectionModel, 'claudeAccountUsage'>
): ProviderRateLimits | null {
  const reading = getObservedAccountUsage(claudeAccountUsage, {
    accountId: account.id,
    ...getProviderAccountRuntime(account)
  })
  return reading && readingNeedsSignIn(reading) && reading.updatedAt < account.lastAuthenticatedAt
    ? null
    : reading
}

/** The folder can still name a login whose credentials are gone; only the usage read finds that out. */
export function claudeAccountNeedsSignIn(
  account: ClaudeAccount,
  model: Pick<AccountsPaneSectionModel, 'claudeAccountUsage'>
): boolean {
  const reading = claudeAccountReading(account, model)
  return (
    account.needsSignIn === true || (reading?.status === 'error' && readingNeedsSignIn(reading))
  )
}

export function reauthenticateClaudeAccount(
  account: ClaudeAccount,
  { accountOwner, runClaudeAccountAction }: AccountsPaneSectionModel,
  copyLink: boolean
): void {
  void runClaudeAccountAction(
    `reauth:${account.id}`,
    () =>
      // A server's login runs there; its prompt in this section relays the link and code.
      accountOwner.kind === 'environment'
        ? signInClaudeAccountOnHost(accountOwner, account.id)
        : withCopiedClaudeLink(
            copyLink,
            window.api.claudeAccounts.reauthenticate({ accountId: account.id, copyLink })
          ),
    getProviderAccountRuntime(account)
  )
}

/** "Sign in again" for an account that needs it, on its own row and on the closed provider's. */
export function ClaudeSignInAgain({
  account,
  model,
  t
}: {
  account: ClaudeAccount
  model: AccountsPaneSectionModel
  t: Translate
}): React.JSX.Element {
  const copy = claudeAccountRowCopy({
    account: { ...account, needsSignIn: true },
    plan: null,
    scopeRuntimeLabel: model.accountRuntime.label,
    isRemoteScope: model.isRemoteAccountScope,
    t
  })
  return (
    <SignInAgainButton
      identity={copy.identity}
      problem={copy.problem ?? { lines: [] }}
      pending={model.claudeAction === `reauth:${account.id}`}
      disabled={model.claudeAction !== 'idle' || model.accountRuntimeUnavailable}
      onSignIn={() => reauthenticateClaudeAccount(account, model, false)}
    />
  )
}

/** Why the machine's own Claude login can't be used; null while it can. */
export function claudeSystemDefaultProblem(
  warning: 'missing' | 'expired' | null,
  machine: string,
  t: Translate
): AccountProblem | null {
  return warning
    ? {
        lines: [
          warning === 'missing'
            ? t(
                'accounts.claude.systemDefaultMissingSignIn',
                'No Claude sign-in was found for {{value0}}.',
                { value0: machine }
              )
            : t(
                'accounts.claude.systemDefaultExpiredSignIn',
                'The Claude login for {{value0}} needs a fresh sign-in.',
                { value0: machine }
              ),
          t(
            'accounts.claude.systemDefaultSignInSteps',
            'Run this in a new terminal on {{value0}}, then refresh usage.',
            { value0: machine }
          )
        ],
        command: 'claude auth login'
      }
    : null
}
