import type { Translate } from '@/i18n/use-translate'
import { selectCodexProviderAccount } from '@/runtime/provider-accounts/observations/runtime-provider-account-selection'
import { AddCliLoginButton, cliLoginIsSaved } from '../add-cli-login'
import { readingNeedsSignIn } from '#shared/agent-usage/rate-limits/usage-sign-out'
import { AccountCard } from '../account-card'
import { SignInStepsButton } from '../account-problem'
import { cliLoginLabel } from '#shared/agent-accounts/cli-login-label'
import { cliLoginHint } from '../cli-login-hint'
import { codexSystemDefaultProblem } from './codex-sign-in-again'
import { AccountUsageDetails, AccountUsageSummary } from '../account-card-usage'
import { getObservedAccountUsage } from '../../../../../../shared/agent-usage/rate-limits/account-usage-observations'
import { getCodexSystemDefaultSubtitle, joinAccountDetails } from '../scope/accounts-pane-runtime'
import {
  clearsHiddenWslLanes,
  getSystemDefaultLanes,
  runSystemDefaultSelect,
  systemDefaultCandidates
} from '../scope/system-default-lanes'
import type { AccountsPaneSectionModel } from '../accounts-pane-types'

function systemDefaultIdentity(model: AccountsPaneSectionModel, t: Translate): string {
  return joinAccountDetails([
    cliLoginLabel('codex', t),
    model.systemCodexIdentity?.email,
    model.accountRuntime.label
  ])
}

/** "Sign in again" for the machine's own login, on its row and on the closed provider's. */
export function codexSystemDefaultSignIn(
  model: AccountsPaneSectionModel,
  t: Translate
): React.JSX.Element | null {
  const problem = codexSystemDefaultProblem(model, t)
  return (
    problem && <SignInStepsButton identity={systemDefaultIdentity(model, t)} problem={problem} />
  )
}

export function renderCodexSystemDefaultButton(
  model: AccountsPaneSectionModel,
  t: Translate
): React.JSX.Element {
  const {
    accountOwner,
    accountRuntime,
    accountRuntimeSentenceLabel,
    accountRuntimeUnavailable,
    accountVisibilityOptions,
    codexAccounts,
    codexAction,
    isRemoteAccountScope,
    runCodexAccountAction,
    systemCodexActive,
    systemCodexIdentity,
    systemCodexNeedsSignIn,
    visibleCodexAccounts
  } = model
  const systemDefaultLanes = getSystemDefaultLanes(
    accountRuntime,
    systemDefaultCandidates(codexAccounts.accounts, visibleCodexAccounts, accountVisibilityOptions),
    codexAccounts,
    isRemoteAccountScope
  )
  const name = cliLoginLabel('codex', t)
  const email = systemCodexIdentity?.authKind === 'oauth' ? systemCodexIdentity.email : null
  const includesWsl = clearsHiddenWslLanes(systemDefaultLanes)
  const reading =
    systemCodexNeedsSignIn || systemCodexIdentity?.authKind === 'api-key'
      ? null
      : getObservedAccountUsage(model.codexAccountUsage, {
          accountId: null,
          runtime: accountRuntime.runtime,
          wslDistro: accountRuntime.wslDistro ?? null
        })
  const signedOut = systemCodexNeedsSignIn || Boolean(reading && readingNeedsSignIn(reading))
  const canAdd = Boolean(email) && !signedOut && !cliLoginIsSaved('codex', model)
  // WSL and older hosts report no identity; a successful reading proves a login there.
  const signInFound = systemCodexIdentity
    ? systemCodexIdentity.hasAuth && systemCodexIdentity.authKind !== 'none'
    : reading?.status === 'ok'
  const hint = signInFound && !signedOut ? cliLoginHint('codex', model, t) : undefined
  return (
    <AccountCard
      title={email ?? name}
      offer={
        canAdd && <AddCliLoginButton provider="codex" identity={systemDefaultIdentity(model, t)} />
      }
      label={systemDefaultIdentity(model, t)}
      selecting={codexAction === 'select:system'}
      info={
        systemCodexNeedsSignIn || systemCodexIdentity?.authKind === 'api-key' ? null : (
          <AccountUsageDetails limits={reading} />
        )
      }
      usage={
        systemCodexIdentity?.authKind === 'api-key' ? undefined : (
          <AccountUsageSummary limits={reading} provider="codex" />
        )
      }
      active={systemCodexActive && model.codexAccountsLoaded !== false}
      problem={codexSystemDefaultProblem(model, t)}
      action={codexSystemDefaultSignIn(model, t)}
      notes={[hint]}
      fullFacts={hint ? [hint] : undefined}
      facts={email && !includesWsl ? [name] : undefined}
      detail={
        email && includesWsl
          ? t('accounts.selection.systemDefaultIncludingWsl', '{{value0}} · including WSL', {
              value0: name
            })
          : !email && (includesWsl || systemCodexIdentity?.authKind === 'api-key')
            ? getCodexSystemDefaultSubtitle(
                systemCodexIdentity,
                accountRuntimeSentenceLabel,
                t,
                includesWsl
              )
            : undefined
      }
      onSelect={() =>
        void runSystemDefaultSelect(
          systemDefaultLanes,
          accountOwner,
          runCodexAccountAction,
          selectCodexProviderAccount
        )
      }
      selectDisabled={
        model.codexAccountsLoaded === false || codexAction !== 'idle' || accountRuntimeUnavailable
      }
    />
  )
}
