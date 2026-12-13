import { X } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { selectClaudeProviderAccount } from '@/runtime/provider-accounts/observations/runtime-provider-account-selection'
import {
  getSystemDefaultLanes,
  clearsHiddenWslLanes,
  systemDefaultCandidates
} from '../scope/system-default-lanes'
import { Button } from '../../../ui/button'
import { getManagedAccountPrimaryLabel } from '../../../../../../shared/agent-accounts/managed-account-display-names'
import { ClaudeIcon } from '../../../status-bar/accounts/provider-icons'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { ClaudeOAuthUsageSetting } from './claude-oauth-usage-setting'
import { RunningSessionSwitchSetting } from '../running-session-switch-setting'
import { claudeAccountSwitchCopy } from '@/lib/provider-accounts/account-switch-copy'
import type { AccountsPaneSectionModel } from '../accounts-pane-types'
import { canOfferClaudeSignInLink, withCopiedClaudeLink } from './claude-sign-in-link-menu'
import { signInClaudeAccountOnHost } from '@/runtime/provider-accounts/sign-in/runtime-host-account-sign-in-client'
import { HostAccountSignInPrompt } from '../sign-in/HostAccountSignInPrompt'
import {
  accountAdditionShownInPrompt,
  cancelAccountAddition,
  trackAccountAddition
} from '../sign-in/account-add-cancel-target'
import { ProviderSection } from '../ProviderSection'
import { renderClaudeAccountRow } from './accounts-pane-claude-account-row'
import { AccountCard, AccountCardPlaceholder } from '../account-card'
import {
  getProviderAccountRuntime,
  providerAccountIsActiveInView
} from '../../../provider-accounts/provider-account-visibility'
import { getClaudeAccountRuntimeLabel } from '../scope/accounts-pane-runtime'
import { getObservedAccountPlan } from '@/lib/provider-accounts/observed-account-plans'
import { getClaudeAccountOrganizationLabel } from '@/lib/provider-accounts/claude-account-label'
import { SavedAccountList } from '../provider-account-list'
import { orderedAccountList } from '../accounts-pane-order'

export function renderClaudeAccountsSection(
  model: AccountsPaneSectionModel,
  t: Translate = translate,
  intlLocale?: string
): React.JSX.Element {
  const {
    accountRuntime,
    accountRuntimeSentenceLabel,
    accountRuntimeUnavailable,
    accountVisibilityOptions,
    claudeAccounts,
    claudeAction,
    isRemoteAccountScope,
    recordFeatureInteraction,
    runClaudeAccountAction,
    settings,
    accountOwner,
    systemClaudeActive,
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
  // Warn only with copy evidence; saving one’s own login as an account is normal.
  const systemDefaultIsSaved =
    !!systemDefaultEmail &&
    claudeAccounts.systemDefaultMayBeCopied === true &&
    !settings.claudeCopiedSystemDefaultNoticeDismissed &&
    claudeAccounts.accounts.some(
      (account) => account.email.toLowerCase() === systemDefaultEmail.toLowerCase()
    )
  const addDisabled = claudeAction !== 'idle' || wslCapabilitiesLoading || accountRuntimeUnavailable
  // Remote additions must run login on the account owner rather than this device.
  const addClaudeAccount = (copyLink: boolean): Promise<void> =>
    runClaudeAccountAction('adding', () =>
      trackAccountAddition('claude', accountOwner, () =>
        accountOwner.kind === 'environment'
          ? signInClaudeAccountOnHost(accountOwner)
          : withCopiedClaudeLink(
              copyLink,
              window.api.claudeAccounts.add({
                runtime: accountRuntime.runtime,
                wslDistro: accountRuntime.wslDistro,
                copyLink
              })
            )
      )
    )
  const active = visibleClaudeAccounts.find((account) =>
    providerAccountIsActiveInView(account, claudeAccounts, accountRuntime, accountVisibilityOptions)
  )
  return (
    <ProviderSection
      key="claude-accounts"
      id="accounts-claude"
      icon={<ClaudeIcon size={18} />}
      status={
        active
          ? getManagedAccountPrimaryLabel(active)
          : (systemDefaultEmail ?? t('accounts.managedData.system', 'System default'))
      }
      error={active?.needsSignIn ? t('accounts.signInRequired', 'Sign in required') : null}
      add={{
        pending: claudeAction === 'adding',
        disabled: addDisabled,
        onClick: () => void addClaudeAccount(false)
      }}
      action={
        !isRemoteAccountScope && canOfferClaudeSignInLink(accountRuntime.runtime)
          ? (expand) => (
              <Button
                variant="ghost-muted"
                size="xs"
                aria-label={t('accounts.claude.copySignInLink', 'Copy sign-in link instead')}
                disabled={addDisabled}
                onClick={() => {
                  expand()
                  void addClaudeAccount(true)
                }}
              >
                {t('accounts.claude.copyLink', 'Copy link')}
              </Button>
            )
          : null
      }
      title={t('auto.components.settings.AccountsPane.26ef4b55be', 'Claude')}
    >
      <div aria-busy={claudeAction !== 'idle'}>
        <SearchableSetting
          title={t('auto.components.settings.AccountsPane.89b9a151c3', 'Claude accounts')}
          description={t(
            'accounts.claude.profileSwitching',
            'Switching applies to the next Claude you start in any tab.'
          )}
          keywords={['claude', 'account', 'rate limit', 'status bar', 'quota']}
          className="space-y-3 py-3"
        >
          {/* Follow the running addition; hide Cancel only when its server prompt already offers it. */}
          {claudeAction === 'adding' && !accountAdditionShownInPrompt('claude', accountOwner) ? (
            <Button
              variant="ghost"
              size="xs"
              onClick={() =>
                void cancelAccountAddition('claude', () =>
                  window.api.claudeAccounts.cancelPendingLogin()
                )
              }
              className="gap-1.5 text-muted-foreground hover:text-foreground"
            >
              <X className="size-3" />
              {t('auto.components.settings.AccountsPane.dbb9626ed1', 'Cancel')}
            </Button>
          ) : null}
          {isRemoteAccountScope ? (
            <HostAccountSignInPrompt
              owner={accountOwner}
              provider="claude"
              hostLabel={accountRuntimeSentenceLabel}
            />
          ) : null}

          <div className="space-y-2">
            <AccountCard
              title={
                systemDefaultEmail
                  ? t('accounts.claude.systemDefaultNamed', 'System default: {{value0}}', {
                      value0: systemDefaultEmail
                    })
                  : t('auto.components.settings.AccountsPane.f2a265f8c7', 'System default')
              }
              active={systemClaudeActive}
              detail={
                <span className="truncate">
                  {skipsWslLanes || shownLaneBlocked
                    ? t(
                        'accounts.selection.claudeWslLanesNotReset',
                        "WSL Claude accounts can't be reset from here yet."
                      )
                    : t('accounts.currentClaude', 'Use the existing Claude login.')}
                </span>
              }
              onSelect={() =>
                void runClaudeAccountAction('select:system', () =>
                  selectClaudeProviderAccount(accountOwner, {
                    accountId: null,
                    runtime: accountRuntime.runtime,
                    wslDistro: accountRuntime.wslDistro
                  })
                )
              }
              selectDisabled={
                claudeAction !== 'idle' || accountRuntimeUnavailable || shownLaneBlocked
              }
            />
            {systemDefaultIsSaved ? (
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
              getSearchText={(account) => {
                const runtimeView = getProviderAccountRuntime(account)
                const plan = getObservedAccountPlan(
                  model.claudeAccountUsage,
                  account.id,
                  runtimeView
                )
                return [
                  account.email,
                  account.displayName,
                  getClaudeAccountOrganizationLabel(account, t),
                  plan,
                  getClaudeAccountRuntimeLabel(account, accountRuntime.label)
                ]
                  .filter(Boolean)
                  .join(' ')
              }}
              emptyState={
                <AccountCardPlaceholder>
                  {t('accounts.empty', 'No saved accounts.')}
                </AccountCardPlaceholder>
              }
              renderAccount={(account, handle) =>
                renderClaudeAccountRow(account, model, t, intlLocale, handle)
              }
            />
          </div>
        </SearchableSetting>
        {isRemoteAccountScope ? null : (
          <ClaudeOAuthUsageSetting
            settings={settings}
            updateSettings={updateSettings}
            recordFeatureInteraction={recordFeatureInteraction}
          />
        )}
        {isRemoteAccountScope ? null : (
          <RunningSessionSwitchSetting
            copy={claudeAccountSwitchCopy(t)}
            value={settings.claudeAccountSwitchRunningSessions}
            onChange={(value) => updateSettings({ claudeAccountSwitchRunningSessions: value })}
          />
        )}
      </div>
    </ProviderSection>
  )
}
