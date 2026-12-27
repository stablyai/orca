import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { selectClaudeProviderAccount } from '@/runtime/provider-accounts/observations/runtime-provider-account-selection'
import {
  getSystemDefaultLanes,
  clearsHiddenWslLanes,
  systemDefaultCandidates
} from '../scope/system-default-lanes'
import { Button } from '../../../ui/button'
import { ClaudeIcon } from '../../../status-bar/accounts/provider-icons'
import type { AccountsPaneSectionModel } from '../accounts-pane-types'
import { AccountProvider, useAccountFilter } from '../account-provider'
import { AccountRosterStatus } from '../account-roster-status'
import { managedProviderSummary } from '../managed-provider-summary'
import { renderClaudeAccountRow } from './accounts-pane-claude-account-row'
import { AccountCard, AccountCardPlaceholder } from '../account-card'
import { getProviderAccountRuntime } from '../../../provider-accounts/provider-account-visibility'
import { SignInStepsButton } from '../account-problem'
import { cliLoginLabel } from '#shared/agent-accounts/cli-login-label'
import { cliLoginHint } from '../cli-login-hint'
import {
  ClaudeSignInAgain,
  claudeAccountNeedsSignIn,
  claudeSystemDefaultProblem
} from './claude-sign-in-again'
import { AccountUsageDetails, AccountUsageSummary } from '../account-card-usage'
import { AddCliLoginButton, cliLoginIsSaved } from '../add-cli-login'
import { readingNeedsSignIn } from '#shared/agent-usage/rate-limits/usage-sign-out'
import { getClaudeAccountRuntimeLabel, joinAccountDetails } from '../scope/accounts-pane-runtime'
import { getObservedAccountPlan } from '@/lib/provider-accounts/observed-account-plans'
import { getClaudeAccountOrganizationLabel } from '@/lib/provider-accounts/claude-account-label'
import { SavedAccountList } from '../provider-account-list'
import { orderedAccountList } from '../accounts-pane-order'
import { getClaudeSystemDefaultAuthWarning } from '../../../../../../shared/agent-accounts/claude/claude-system-default-auth-warning'

export function renderClaudeAccountsSection(
  model: AccountsPaneSectionModel,
  t: Translate = translate,
  intlLocale?: string
): React.JSX.Element {
  return <ClaudeAccounts key="claude-accounts" model={model} t={t} intlLocale={intlLocale} />
}

function ClaudeAccounts({
  model,
  t,
  intlLocale
}: {
  model: AccountsPaneSectionModel
  t: Translate
  intlLocale?: string
}) {
  const name = 'Claude'
  const { query, match } = useAccountFilter(name)
  const summary = managedProviderSummary(model, 'claude', t)
  const searchText = (account: AccountsPaneSectionModel['visibleClaudeAccounts'][number]) => {
    const runtimeView = getProviderAccountRuntime(account)
    const plan = getObservedAccountPlan(model.claudeAccountUsage, account.id, runtimeView)
    return [
      account.email,
      account.displayName,
      getClaudeAccountOrganizationLabel(account, t),
      plan,
      getClaudeAccountRuntimeLabel(account, accountRuntime.label)
    ]
      .filter(Boolean)
      .join(' ')
  }
  const {
    accountRuntime,
    accountRuntimeSentenceLabel,
    accountRuntimeUnavailable,
    accountVisibilityOptions,
    claudeAccounts,
    claudeAction,
    isRemoteAccountScope,
    runClaudeAccountAction,
    settings,
    accountOwner,
    updateSettings,
    visibleClaudeAccounts,
    wslCapabilitiesLoading
  } = model
  // Remote Claude has no targeted select, so System default resets only the shown lane and says so.
  const skipsWslLanes = clearsHiddenWslLanes(
    getSystemDefaultLanes(
      accountRuntime,
      systemDefaultCandidates(
        claudeAccounts.accounts,
        visibleClaudeAccounts,
        accountVisibilityOptions
      ),
      claudeAccounts,
      isRemoteAccountScope
    )
  )
  // The shown lane itself is a remote WSL lane, which the host cannot reset at all.
  const shownLaneBlocked = isRemoteAccountScope && accountRuntime.runtime === 'wsl'
  // System default belongs to the host home, never a WSL distro.
  const systemDefaultEmail =
    accountRuntime.runtime === 'host' ? claudeAccounts.systemDefaultEmail : undefined
  // Known whether or not this row says so: a warning shows only where this login is in use.
  const systemSignedOut = getClaudeSystemDefaultAuthWarning({
    runtime: accountRuntime.runtime,
    systemDefaultNeedsSignIn: claudeAccounts.systemDefaultNeedsSignIn,
    reading: summary.systemUsage
  })
  const systemDefaultAuthWarning = summary.systemActive ? systemSignedOut : null
  const systemProblem = claudeSystemDefaultProblem(
    skipsWslLanes || shownLaneBlocked ? null : systemDefaultAuthWarning,
    accountRuntimeSentenceLabel,
    t
  )
  // Warn only with copy evidence; saving one’s own login as an account is normal.
  const systemDefaultIsSaved =
    !!systemDefaultEmail &&
    claudeAccounts.systemDefaultMayBeCopied === true &&
    !settings.claudeCopiedSystemDefaultNoticeDismissed &&
    claudeAccounts.accounts.some(
      (account) => account.email.toLowerCase() === systemDefaultEmail.toLowerCase()
    )
  const systemLabel = cliLoginLabel('claude', t)
  const systemIdentity = joinAccountDetails([systemLabel, systemDefaultEmail, accountRuntime.label])
  const canAdd =
    Boolean(systemDefaultEmail) &&
    !systemSignedOut &&
    !(summary.systemUsage && readingNeedsSignIn(summary.systemUsage)) &&
    !cliLoginIsSaved('claude', model)
  const hint =
    !systemSignedOut && (systemDefaultEmail || summary.systemUsage?.status === 'ok')
      ? cliLoginHint('claude', model, t)
      : undefined
  const systemSignIn = systemProblem && (
    <SignInStepsButton identity={systemIdentity} problem={systemProblem} />
  )
  const accountInUse = visibleClaudeAccounts.find(({ id }) => id === summary.accountId)
  const showSystem = match(systemLabel, systemDefaultEmail)
  return (
    <AccountProvider
      id="accounts-claude"
      name={name}
      count={summary.count}
      current={summary.current}
      limits={systemProblem ? null : summary.limits}
      signInAgain={
        accountInUse && claudeAccountNeedsSignIn(accountInUse, model) ? (
          <ClaudeSignInAgain account={accountInUse} model={model} t={t} />
        ) : (
          systemSignIn
        )
      }
      matches={showSystem}
      matchedCount={
        query
          ? visibleClaudeAccounts.filter((account) => match(searchText(account))).length
          : undefined
      }
      title={
        <span className="flex items-center gap-2">
          <ClaudeIcon size={16} />
          {t('auto.components.settings.AccountsPane.26ef4b55be', 'Claude')}
        </span>
      }
    >
      <div
        data-settings-search-title={t(
          'auto.components.settings.AccountsPane.89b9a151c3',
          'Claude accounts'
        )}
        className="@container"
      >
        {!summary.loaded ? (
          <AccountRosterStatus model={model} />
        ) : (
          <>
            <SavedAccountList
              {...orderedAccountList(
                model.accountOrder,
                'claude',
                claudeAccounts.accounts,
                visibleClaudeAccounts,
                claudeAction !== 'idle' || accountRuntimeUnavailable || wslCapabilitiesLoading,
                ({ id }) =>
                  id !== summary.accountId && model.pausedAccounts?.isPaused('claude', id) === true
              )}
              resetKey={`${accountOwner.kind}:${accountOwner.kind === 'environment' ? accountOwner.environmentId : 'local'}:${accountRuntime.runtime}:${accountRuntime.wslDistro ?? ''}`}
              t={t}
              getSearchText={searchText}
              emptyState={
                <AccountCardPlaceholder>
                  {isRemoteAccountScope
                    ? t(
                        'auto.components.settings.AccountsPane.remoteEmptyClaudeAccounts',
                        '{{value0}} uses the Claude CLI login. Add accounts on that server.',
                        { value0: accountRuntimeSentenceLabel }
                      )
                    : t(
                        'auto.components.settings.AccountsPane.3fe7862418',
                        '{{value0}} uses the Claude CLI login until you add an account here.',
                        { value0: accountRuntimeSentenceLabel }
                      )}
                </AccountCardPlaceholder>
              }
              renderAccount={(account, handle) =>
                renderClaudeAccountRow(account, model, t, intlLocale, handle)
              }
            />
            {showSystem && (
              <AccountCard
                label={systemIdentity}
                selecting={claudeAction === 'select:system'}
                info={<AccountUsageDetails limits={summary.systemUsage} />}
                usage={<AccountUsageSummary limits={summary.systemUsage} provider="claude" />}
                title={systemDefaultEmail ?? systemLabel}
                offer={canAdd && <AddCliLoginButton provider="claude" identity={systemIdentity} />}
                active={summary.systemActive}
                problem={systemProblem}
                action={systemSignIn}
                facts={systemDefaultEmail ? [systemLabel] : undefined}
                fullFacts={hint ? [hint] : undefined}
                notes={[hint]}
                detail={
                  shownLaneBlocked
                    ? t(
                        'accounts.selection.claudeWslLanesNotReset',
                        "WSL Claude accounts can't be reset from here yet."
                      )
                    : skipsWslLanes
                      ? t(
                          'accounts.selection.claudeSwitchesHostOnly',
                          'Switches the host only. WSL keeps its current Claude account.'
                        )
                      : undefined
                }
                onSelect={
                  // Reapplying this login cannot sign it in.
                  systemProblem
                    ? undefined
                    : () =>
                        void runClaudeAccountAction('select:system', () =>
                          selectClaudeProviderAccount(accountOwner, {
                            accountId: null,
                            runtime: accountRuntime.runtime,
                            wslDistro: accountRuntime.wslDistro
                          })
                        )
                }
                selectDisabled={
                  model.claudeAccountsLoaded === false ||
                  claudeAction !== 'idle' ||
                  accountRuntimeUnavailable ||
                  shownLaneBlocked ||
                  wslCapabilitiesLoading
                }
              />
            )}
            {showSystem && systemDefaultIsSaved ? (
              <div className="flex items-start justify-between gap-2">
                <p className="text-xs text-muted-foreground">
                  {t(
                    'accounts.claude.systemDefaultIsSaved',
                    'The Claude CLI login is signed in as {{value0}}, which is also a saved account. An earlier Orca version may have copied that login there. If it is not your own login, select Claude CLI login and run claude /login.',
                    { value0: systemDefaultEmail }
                  )}
                </p>
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => updateSettings({ claudeCopiedSystemDefaultNoticeDismissed: true })}
                >
                  {t('accounts.claude.systemDefaultIsSavedDismiss', 'Dismiss')}
                </Button>
              </div>
            ) : null}
          </>
        )}
      </div>
    </AccountProvider>
  )
}
