import { useEffect, useState } from 'react'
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
import { ClaudeConfigFolderLine } from './claude-config-folder-line'
import { pickClaudeConfigFolder } from './pick-claude-config-folder'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { AccountCard } from '../account-card'
import { getProviderAccountRuntime } from '../../../provider-accounts/provider-account-visibility'
import { SignInStepsButton } from '../account-problem'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import { getRendererAppPlatform } from '@/app-shell/platform/renderer-app-platform'
import { cliLoginLabel } from '#shared/agent-accounts/cli-login-label'
import { cliLoginHint } from '../cli-login-hint'
import {
  ClaudeSignInAgain,
  claudeAccountNeedsSignIn,
  claudeSystemDefaultProblem
} from './claude-sign-in-again'
import { AccountUsageDetails, AccountUsageSummary } from '../account-card-usage'
import { AddCliLoginButton, cliLoginIsSaved, NoCliLoginButton } from '../add-cli-login'
import { getClaudeAccountRuntimeLabel, joinAccountDetails } from '../scope/accounts-pane-runtime'
import { getObservedAccountPlan } from '@/lib/provider-accounts/observed-account-plans'
import { getClaudeAccountOrganizationLabel } from '@/lib/provider-accounts/claude-account-label'
import { SavedAccountList } from '../provider-account-list'
import { orderedAccountList } from '../accounts-pane-order'
import {
  claudeCliLoginIsSignedOut,
  getClaudeCliLoginState
} from '../../../../../../shared/agent-accounts/claude/claude-system-default-auth-warning'

export function renderClaudeAccountsSection(
  model: AccountsPaneSectionModel,
  t: Translate = translate,
  intlLocale?: string
): React.JSX.Element {
  return <ClaudeAccounts key="claude-accounts" model={model} t={t} intlLocale={intlLocale} />
}

/** Reads the logins that aren't in use, as opening the status bar menu does. */
async function readUnusedClaudeLogins(): Promise<void> {
  await appStoreActions.fetchInactiveClaudeAccountUsage()
  // The readings are pushed on their own; take them in before calling the read over.
  await appStoreActions.fetchRateLimits()
}

/** Keeps the System default card reachable whenever it is active, has a login, or has a chosen config folder. */
export function shouldShowClaudeSystemDefaultRow(args: {
  systemActive: boolean
  noLogin: boolean
  rowWaits: boolean
  chosenConfigDir: boolean
}): boolean {
  return args.systemActive || args.chosenConfigDir || !(args.noLogin || args.rowWaits)
}

/** Asks once while `needed`, and is true until that read is over, whether or not it answered. */
export function useRequestedRead(needed: boolean, read: () => Promise<void>): boolean {
  const [over, setOver] = useState(false)
  useEffect(() => {
    if (!needed) {
      return
    }
    let current = true
    const end = (): void => {
      if (current) {
        setOver(true)
      }
    }
    void read().then(end, end)
    return () => {
      current = false
      setOver(false)
    }
  }, [needed, read])
  return needed && !over
}

function useClaudeCliLogin(
  model: AccountsPaneSectionModel,
  summary: ReturnType<typeof managedProviderSummary>
) {
  const {
    accountRuntime,
    claudeAccounts,
    settings,
    accountVisibilityOptions,
    isRemoteAccountScope
  } = model
  // System default belongs to the host home, never a WSL distro.
  const systemDefaultEmail =
    accountRuntime.runtime === 'host' ? claudeAccounts.systemDefaultEmail : undefined
  const systemLogin = {
    runtime: accountRuntime.runtime,
    systemDefaultNeedsSignIn: claudeAccounts.systemDefaultNeedsSignIn,
    reading: summary.systemUsage
  }
  const signedOut = claudeCliLoginIsSignedOut(systemLogin)
  const usageHidden = useAppStoreKey(
    'rateLimits',
    ({ claude }) => claude?.status === 'unavailable' && claude.updatedAt === 0
  )
  const usageOff = usageHidden || settings.claudeOAuthUsageEnabled === false
  // Local macOS and Linux owners report no platform.
  const ownerPlatform =
    accountVisibilityOptions.ownerPlatform ??
    (isRemoteAccountScope ? null : getRendererAppPlatform())
  const loginState = getClaudeCliLoginState({
    ...systemLogin,
    email: systemDefaultEmail,
    hostReading: summary.systemActive ? model.serverClaudeReading : null,
    needsRead: ownerPlatform === 'darwin' && (isRemoteAccountScope || !usageOff)
  })
  const rowUnread = summary.loaded && !summary.systemActive && loginState === 'unread'
  // This page can ask only this computer to read a login that isn't in use.
  const rowWaits = useRequestedRead(rowUnread && !isRemoteAccountScope, readUnusedClaudeLogins)
  const noLogin = loginState === 'missing'
  const systemInUse = summary.systemActive && !noLogin && loginState !== 'unread'
  const systemDefaultAuthWarning =
    summary.systemActive && (loginState === 'missing' || loginState === 'expired')
      ? loginState
      : null
  return {
    systemDefaultEmail,
    signedOut,
    loginState,
    rowWaits,
    noLogin,
    systemInUse,
    systemDefaultAuthWarning
  }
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
  const {
    systemDefaultEmail,
    signedOut,
    loginState,
    rowWaits,
    noLogin,
    systemInUse,
    systemDefaultAuthWarning
  } = useClaudeCliLogin(model, summary)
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
  const canAdd = Boolean(systemDefaultEmail) && !signedOut && !cliLoginIsSaved('claude', model)
  const hint = cliLoginHint('claude', model, loginState === 'unread' ? 'unread' : signedOut, t)
  const systemSignIn =
    systemProblem &&
    (noLogin ? (
      <NoCliLoginButton provider="claude" identity={systemIdentity} hint={systemProblem.lines[0]} />
    ) : (
      <SignInStepsButton identity={systemIdentity} problem={systemProblem} />
    ))
  const accountInUse = visibleClaudeAccounts.find(({ id }) => id === summary.accountId)
  const hasHostConfigFolder = Boolean(
    claudeAccounts.systemDefaultConfigDir &&
    !isRemoteAccountScope &&
    !isWebClientLocation() &&
    accountRuntime.runtime === 'host'
  )
  const showSystem =
    shouldShowClaudeSystemDefaultRow({
      systemActive: summary.systemActive,
      noLogin,
      rowWaits,
      chosenConfigDir: hasHostConfigFolder && claudeAccounts.systemDefaultConfigDirChosen === true
    }) && match(systemLabel, systemDefaultEmail)
  return (
    <AccountProvider
      id="accounts-claude"
      name={name}
      count={summary.count}
      current={summary.current}
      currentHint={summary.systemActive ? hint : undefined}
      limits={systemProblem ? null : summary.limits}
      signInAgain={
        accountInUse && claudeAccountNeedsSignIn(accountInUse, model) ? (
          <ClaudeSignInAgain account={accountInUse} model={model} t={t} />
        ) : (
          systemSignIn
        )
      }
      shortSignIn={summary.systemActive && noLogin}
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
                active={systemInUse}
                problem={systemProblem}
                action={systemSignIn}
                shortAction={noLogin}
                facts={systemDefaultEmail ? [systemLabel] : undefined}
                fullFacts={[hint]}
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
                folder={
                  hasHostConfigFolder && claudeAccounts.systemDefaultConfigDir ? (
                    <ClaudeConfigFolderLine
                      dir={claudeAccounts.systemDefaultConfigDir}
                      chosen={claudeAccounts.systemDefaultConfigDirChosen === true}
                      problem={claudeAccounts.systemDefaultConfigDirProblem}
                      systemDefault
                      identity={systemIdentity}
                      disabled={claudeAction !== 'idle' || accountRuntimeUnavailable}
                      t={t}
                      onChange={() =>
                        void runClaudeAccountAction('configDir:system', () =>
                          pickClaudeConfigFolder(
                            null,
                            claudeAccounts.systemDefaultConfigDir,
                            claudeAccounts
                          )
                        )
                      }
                      onReset={() =>
                        void runClaudeAccountAction('configDir:system', () =>
                          window.api.claudeAccounts.setConfigDir({ accountId: null, dir: null })
                        )
                      }
                    />
                  ) : undefined
                }
                onSelect={
                  // Choosing this login again cannot sign it in.
                  noLogin || systemProblem || (summary.systemActive && !systemInUse)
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
