import { useContext } from 'react'
import { ProviderDirectory } from '../account-provider'
import type { CodexRateLimitAccountsState } from '#shared/agent-accounts/managed-account-types'
import { getCodexAccountAuthWarning } from '#shared/agent-accounts/codex/codex-account-auth-warning'
import { getObservedAccountUsage } from '#shared/agent-usage/rate-limits/account-usage-observations'
import type { Translate } from '@/i18n/use-translate'
import { signInCodexAccountOnHost } from '@/runtime/provider-accounts/sign-in/runtime-host-account-sign-in-client'
import { getProviderAccountRuntime } from '@/components/provider-accounts/provider-account-visibility'
import { SignInAgainButton, type AccountProblem } from '../AccountProblem'
import type { AccountsPaneSectionModel } from '../accounts-pane-types'
import { formatLastSignedIn } from '../scope/accounts-pane-runtime'
import { codexAccountSignInState } from './codex-account-sign-in-state'

type CodexAccount = CodexRateLimitAccountsState['accounts'][number]

/** Whether a saved account must sign in again, from its own usage and the active login's poll. */
export function readCodexAccountSignIn(account: CodexAccount, model: AccountsPaneSectionModel) {
  return codexAccountSignInState({
    // Desktop rate-limit polls cannot describe remote-owned account auth.
    needsReauthentication:
      !model.isRemoteAccountScope &&
      Boolean(
        getCodexAccountAuthWarning({
          limits: model.codexRateLimits,
          target: model.codexRateLimitTarget,
          runtime: model.accountRuntime,
          activeAccountId: model.activeCodexAccountId,
          accountId: account.id
        })
      ),
    usage: getObservedAccountUsage(model.codexAccountUsage, {
      accountId: account.id,
      ...getProviderAccountRuntime(account)
    }),
    lastAuthenticatedAt: account.lastAuthenticatedAt
  })
}

export function codexAccountProblem(
  account: CodexAccount,
  active: boolean,
  t: Translate,
  intlLocale?: string
): AccountProblem {
  const lastSignedIn = formatLastSignedIn(account.lastAuthenticatedAt, t, intlLocale)
  return {
    lines: [
      t(
        'auto.components.settings.AccountsPane.3d245ef7d9',
        'Codex reported this sign-in is out of date'
      ),
      ...(active
        ? [
            t(
              'accounts.codex.signInBeforeSessions',
              'Sign in again before starting new Codex sessions.'
            )
          ]
        : []),
      ...(lastSignedIn ? [lastSignedIn] : [])
    ]
  }
}

export function reauthenticateCodexAccount(
  account: CodexAccount,
  { accountOwner, runCodexAccountAction }: AccountsPaneSectionModel
): void {
  void runCodexAccountAction(
    `reauth:${account.id}`,
    () =>
      accountOwner.kind === 'environment'
        ? signInCodexAccountOnHost(accountOwner, account.id)
        : window.api.codexAccounts.reauthenticate({ accountId: account.id }),
    getProviderAccountRuntime(account)
  )
}

/** "Sign in again" for an account that needs it, on its own row and on the closed provider's. */
export function CodexSignInAgain({
  account,
  identity,
  problem,
  model
}: {
  account: CodexAccount
  identity: string
  problem: AccountProblem
  model: AccountsPaneSectionModel
}): React.JSX.Element {
  const directory = useContext(ProviderDirectory)
  return (
    <SignInAgainButton
      identity={identity}
      problem={problem}
      pending={model.codexAction === `reauth:${account.id}`}
      disabled={
        model.codexAction !== 'idle' || !!model.codexLoginUrl || model.accountRuntimeUnavailable
      }
      onSignIn={() => {
        directory?.reveal('accounts-codex')
        reauthenticateCodexAccount(account, model)
      }}
    />
  )
}

/** Why the machine's own Codex login can't be used; null while it can. */
export function codexSystemDefaultProblem(
  model: AccountsPaneSectionModel,
  t: Translate
): AccountProblem | null {
  if (!model.systemCodexNeedsSignIn) {
    return null
  }
  const value0 = model.accountRuntimeSentenceLabel
  if (model.systemCodexMissingSignIn) {
    return {
      lines: [
        t(
          'auto.components.settings.AccountsPane.codexSystemDefaultNeedsSignIn',
          'No Codex sign-in was found for {{value0}}.',
          { value0 }
        )
      ]
    }
  }
  return {
    lines: [
      t(
        'auto.components.settings.AccountsPane.e4a28e8894',
        'Sign in to Codex again on {{value0}} before starting new sessions.',
        { value0 }
      ),
      t(
        'accounts.claude.systemDefaultSignInSteps',
        'Run this in a new terminal on {{value0}}, then refresh usage.',
        { value0 }
      )
    ],
    command: 'codex login'
  }
}
