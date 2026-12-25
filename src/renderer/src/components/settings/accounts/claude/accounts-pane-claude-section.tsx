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
import { AccountUsageDetails, AccountUsageSummary } from '../account-card-usage'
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
  // An unused host also gets a timestamped 'unavailable' reading when no credentials exist.
  const configured =
    !summary.loaded ||
    visibleClaudeAccounts.length > 0 ||
    Boolean(
      systemDefaultEmail ||
      (accountRuntime.runtime === 'host' && claudeAccounts.systemDefaultNeedsSignIn)
    ) ||
    summary.systemUsage?.status === 'ok' ||
    summary.systemUsage?.status === 'error' ||
    Boolean(summary.systemUsage?.usageMetadata?.apiKeyBilling)
  const systemDefaultAuthWarning = summary.systemActive
    ? getClaudeSystemDefaultAuthWarning({
        runtime: accountRuntime.runtime,
        systemDefaultNeedsSignIn: claudeAccounts.systemDefaultNeedsSignIn,
        reading: summary.systemUsage
      })
    : null
  const systemClaudeNeedsSignIn =
    !skipsWslLanes && !shownLaneBlocked && systemDefaultAuthWarning !== null
  // Warn only with copy evidence; saving one’s own login as an account is normal.
  const systemDefaultIsSaved =
    !!systemDefaultEmail &&
    claudeAccounts.systemDefaultMayBeCopied === true &&
    !settings.claudeCopiedSystemDefaultNoticeDismissed &&
    claudeAccounts.accounts.some(
      (account) => account.email.toLowerCase() === systemDefaultEmail.toLowerCase()
    )
  const systemLabel = t('auto.components.settings.AccountsPane.f2a265f8c7', 'System default')
  const showSystem = match(systemLabel, systemDefaultEmail)
  return (
    <AccountProvider
      id="accounts-claude"
      name={name}
      count={summary.count}
      configured={configured}
      current={configured ? summary.current : undefined}
      limits={configured && !systemClaudeNeedsSignIn ? summary.limits : null}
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
        ) : !configured ? (
          <AccountCardPlaceholder>
            {t(
              'auto.components.settings.Settings.21f09426ea',
              'Orca uses your existing logins. Add accounts here to switch between them.'
            )}
          </AccountCardPlaceholder>
        ) : (
          <>
            <SavedAccountList
              {...orderedAccountList(
                model.accountOrder,
                'claude',
                claudeAccounts.accounts,
                visibleClaudeAccounts,
                claudeAction !== 'idle' || accountRuntimeUnavailable || wslCapabilitiesLoading
              )}
              resetKey={`${accountOwner.kind}:${accountOwner.kind === 'environment' ? accountOwner.environmentId : 'local'}:${accountRuntime.runtime}:${accountRuntime.wslDistro ?? ''}`}
              t={t}
              getSearchText={searchText}
              emptyState={
                <AccountCardPlaceholder>
                  {isRemoteAccountScope
                    ? t(
                        'auto.components.settings.AccountsPane.remoteEmptyClaudeAccounts',
                        '{{value0}} uses its default Claude login. Add accounts on that server.',
                        { value0: accountRuntimeSentenceLabel }
                      )
                    : t(
                        'auto.components.settings.AccountsPane.3fe7862418',
                        '{{value0}} uses its default Claude login until you add an account here.',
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
                label={joinAccountDetails([
                  'Claude',
                  systemLabel,
                  systemDefaultEmail,
                  accountRuntime.label
                ])}
                selecting={claudeAction === 'select:system'}
                info={
                  !systemClaudeNeedsSignIn &&
                  summary.systemUsage && <AccountUsageDetails limits={summary.systemUsage} />
                }
                usage={
                  !systemClaudeNeedsSignIn ? (
                    <AccountUsageSummary limits={summary.systemUsage} />
                  ) : undefined
                }
                title={
                  systemDefaultEmail
                    ? t('accounts.claude.systemDefaultNamed', 'System default: {{value0}}', {
                        value0: systemDefaultEmail
                      })
                    : t('auto.components.settings.AccountsPane.f2a265f8c7', 'System default')
                }
                active={summary.systemActive}
                attention={
                  systemClaudeNeedsSignIn &&
                  t('auto.components.settings.AccountsPane.93c47b333a', 'Needs sign-in')
                }
                detail={
                  <>
                    <span className="truncate">
                      {shownLaneBlocked
                        ? t(
                            'accounts.selection.claudeWslLanesNotReset',
                            "WSL Claude accounts can't be reset from here yet."
                          )
                        : skipsWslLanes
                          ? t(
                              'accounts.selection.claudeSwitchesHostOnly',
                              'Switches the host only. WSL keeps its current Claude account.'
                            )
                          : systemClaudeNeedsSignIn
                            ? systemDefaultAuthWarning === 'missing'
                              ? t(
                                  'accounts.claude.systemDefaultMissingSignIn',
                                  'No Claude sign-in was found for {{value0}}.',
                                  { value0: accountRuntimeSentenceLabel }
                                )
                              : t(
                                  'accounts.claude.systemDefaultExpiredSignIn',
                                  'The Claude login for {{value0}} needs a fresh sign-in.',
                                  { value0: accountRuntimeSentenceLabel }
                                )
                            : t(
                                'auto.components.settings.AccountsPane.e05d0ff737',
                                'Use the Claude login on {{value0}}.',
                                { value0: accountRuntimeSentenceLabel }
                              )}
                    </span>
                    {systemClaudeNeedsSignIn && (
                      <span className="block">
                        {t(
                          'accounts.claude.systemDefaultSignInHelp',
                          'Run claude auth login in a new terminal on {{value0}}, then refresh usage.',
                          { value0: accountRuntimeSentenceLabel }
                        )}
                      </span>
                    )}
                  </>
                }
                onSelect={
                  // Reapplying this login cannot sign it in.
                  systemClaudeNeedsSignIn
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
                    'System default is signed in as {{value0}}, which is also a saved account. An earlier Orca version may have copied that login there. If it is not your own login, select System default and run claude /login.',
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
