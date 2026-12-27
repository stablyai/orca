import type { Translate } from '@/i18n/use-translate'
import { selectCodexProviderAccount } from '@/runtime/provider-accounts/observations/runtime-provider-account-selection'
import { AccountCard } from '../account-card'
import { cliLoginHint } from '../cli-login-hint'
import { AccountUsageDetails, AccountUsageSummary } from '../account-card-usage'
import { cliLoginLabel } from '#shared/agent-accounts/cli-login-label'
import { getObservedAccountUsage } from '../../../../../../shared/agent-usage/rate-limits/account-usage-observations'
import { getCodexSystemDefaultSubtitle, joinAccountDetails } from '../scope/accounts-pane-runtime'
import {
  clearsHiddenWslLanes,
  getSystemDefaultLanes,
  runSystemDefaultSelect,
  systemDefaultCandidates
} from '../scope/system-default-lanes'
import type { AccountsPaneSectionModel } from '../accounts-pane-types'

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
    systemCodexMissingSignIn,
    systemCodexNeedsSignIn,
    visibleCodexAccounts
  } = model
  const systemDefaultLanes = getSystemDefaultLanes(
    accountRuntime,
    systemDefaultCandidates(codexAccounts.accounts, visibleCodexAccounts, accountVisibilityOptions),
    codexAccounts,
    isRemoteAccountScope
  )
  const title = cliLoginLabel('codex', t)
  const reading =
    systemCodexNeedsSignIn || systemCodexIdentity?.authKind === 'api-key'
      ? null
      : getObservedAccountUsage(model.codexAccountUsage, {
          accountId: null,
          runtime: accountRuntime.runtime,
          wslDistro: accountRuntime.wslDistro ?? null
        })
  // WSL and older hosts report no identity; a successful reading proves a login there.
  const signInFound = systemCodexIdentity
    ? systemCodexIdentity.hasAuth && systemCodexIdentity.authKind !== 'none'
    : !systemCodexMissingSignIn && reading?.status === 'ok'
  return (
    <AccountCard
      title={title}
      titleHint={signInFound ? cliLoginHint('codex', model, t) : undefined}
      label={joinAccountDetails([title, systemCodexIdentity?.email, accountRuntime.label])}
      selecting={codexAction === 'select:system'}
      info={reading && <AccountUsageDetails limits={reading} />}
      usage={
        !systemCodexNeedsSignIn && systemCodexIdentity?.authKind !== 'api-key' ? (
          <AccountUsageSummary limits={reading} />
        ) : undefined
      }
      active={systemCodexActive && model.codexAccountsLoaded !== false}
      attention={
        systemCodexNeedsSignIn &&
        t('auto.components.settings.AccountsPane.93c47b333a', 'Needs sign-in')
      }
      detail={
        systemCodexNeedsSignIn
          ? systemCodexMissingSignIn
            ? t(
                'auto.components.settings.AccountsPane.codexSystemDefaultNeedsSignIn',
                'No Codex sign-in was found for {{value0}}.',
                { value0: accountRuntimeSentenceLabel }
              )
            : t(
                'auto.components.settings.AccountsPane.fd62f37c24',
                'The Codex login on {{value0}} is out of date.',
                { value0: accountRuntimeSentenceLabel }
              )
          : getCodexSystemDefaultSubtitle(
              systemCodexIdentity,
              accountRuntimeSentenceLabel,
              t,
              clearsHiddenWslLanes(systemDefaultLanes)
            )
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
