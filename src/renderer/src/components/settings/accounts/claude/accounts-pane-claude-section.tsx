import { Loader2, Plus, X } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { selectClaudeProviderAccount } from '@/runtime/provider-accounts/observations/runtime-provider-account-selection'
import {
  getSystemDefaultLanes,
  clearsHiddenWslLanes,
  systemDefaultCandidates
} from '../scope/system-default-lanes'
import { Button } from '../../../ui/button'
import { ButtonGroup } from '../../../ui/button-group'
import { Label } from '../../../ui/label'
import { ClaudeIcon } from '../../../status-bar/accounts/provider-icons'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { ClaudeOAuthUsageSetting } from './claude-oauth-usage-setting'
import { RunningSessionSwitchSetting } from '../running-session-switch-setting'
import { claudeAccountSwitchCopy } from '@/lib/provider-accounts/account-switch-copy'
import type { AccountsPaneSectionModel } from '../accounts-pane-types'
import {
  canOfferClaudeSignInLink,
  ClaudeSignInLinkMenu,
  withCopiedClaudeLink
} from './claude-sign-in-link-menu'
import { signInClaudeAccountOnHost } from '@/runtime/provider-accounts/sign-in/runtime-host-account-sign-in-client'
import { HostAccountSignInPrompt } from '../sign-in/HostAccountSignInPrompt'
import {
  accountAdditionShownInPrompt,
  cancelAccountAddition,
  trackAccountAddition
} from '../sign-in/account-add-cancel-target'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import { renderClaudeAccountRow } from './accounts-pane-claude-account-row'
import { AccountCard, AccountCardPlaceholder } from '../account-card'
import {
  getProviderAccountActiveIdForView,
  getProviderAccountRuntime
} from '../../../provider-accounts/provider-account-visibility'
import { getClaudeSystemDefaultSignInWarning } from './claude-account-auth-warning'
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
    remoteAccountScopeNotice,
    runClaudeAccountAction,
    settings,
    accountOwner,
    systemClaudeActive,
    updateSettings,
    visibleClaudeAccounts,
    wslCapabilitiesLoading
  } = model
  const { claudeSignInPoll } = model
  const systemClaudeNeedsSignIn = claudeSignInPoll
    ? claudeSignInPoll[0] &&
      getClaudeSystemDefaultSignInWarning({
        limits: isRemoteAccountScope ? null : claudeSignInPoll[1],
        target: claudeSignInPoll[2],
        runtime: accountRuntime,
        defaultWslDistro: model.wslDistros[0] ?? null,
        activeAccountId: getProviderAccountActiveIdForView(claudeAccounts, accountRuntime)
      }) !== null
    : false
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
  return (
    <div key="claude-accounts" id="accounts-claude" className="scroll-mt-6">
      <SettingsGroup
        title={
          <span className="flex items-center gap-2">
            <ClaudeIcon size={16} />
            {t('auto.components.settings.AccountsPane.26ef4b55be', 'Claude')}
          </span>
        }
        description={t(
          'auto.components.settings.AccountsPane.72b36ea174',
          'Optional. Orca can use your normal Claude login; add accounts only if you want quick switching without moving chat sessions.'
        )}
      >
        <SearchableSetting
          title={t('auto.components.settings.AccountsPane.89b9a151c3', 'Claude accounts')}
          description={t(
            'accounts.claude.profileSwitching',
            'Switching applies to the next Claude you start in any tab.'
          )}
          keywords={['claude', 'account', 'rate limit', 'status bar', 'quota']}
          className="space-y-3 py-3"
        >
          <div className="flex items-center justify-between gap-3">
            <div className="space-y-0.5">
              <Label>{t('auto.components.settings.AccountsPane.94d351af4a', 'Accounts')}</Label>
              <p className="text-xs text-muted-foreground">
                {isRemoteAccountScope
                  ? t(
                      'accounts.remoteScopeAccountsAddHere',
                      'Showing accounts managed by {{value0}}. New accounts sign in there; you finish in this device’s browser.',
                      { value0: accountRuntimeSentenceLabel }
                    )
                  : t(
                      'auto.components.settings.AccountsPane.c0a52abfc5',
                      'Showing accounts for {{value0}}. New accounts are added there.',
                      { value0: accountRuntimeSentenceLabel }
                    )}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <ButtonGroup>
                <Button
                  variant="outline"
                  size="xs"
                  onClick={() => void addClaudeAccount(false)}
                  disabled={addDisabled}
                  className="gap-1.5"
                >
                  {claudeAction === 'adding' ? (
                    <Loader2 className="size-3 animate-spin" />
                  ) : (
                    <Plus className="size-3" />
                  )}
                  {t('auto.components.settings.AccountsPane.7e9977b560', 'Add account')}
                </Button>
                {!isRemoteAccountScope && canOfferClaudeSignInLink(accountRuntime.runtime) ? (
                  <ClaudeSignInLinkMenu
                    variant="outline"
                    disabled={addDisabled}
                    onCopyLink={() => void addClaudeAccount(true)}
                  />
                ) : null}
              </ButtonGroup>
              {/* Follow the running addition; hide Cancel only when its server prompt already offers it. */}
              {claudeAction === 'adding' &&
              !accountAdditionShownInPrompt('claude', accountOwner) ? (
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
            </div>
          </div>
          {remoteAccountScopeNotice}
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
                    : t(
                        'auto.components.settings.AccountsPane.e05d0ff737',
                        'Use your current {{value0}} Claude login.',
                        { value0: accountRuntimeSentenceLabel }
                      )}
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
              attention={
                systemClaudeNeedsSignIn &&
                t('auto.components.settings.AccountsPane.93c47b333a', 'Needs sign-in')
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
                  {isRemoteAccountScope
                    ? t(
                        'auto.components.settings.AccountsPane.remoteEmptyClaudeAccounts',
                        'No managed Claude accounts on {{value0}}. It uses its system default Claude login; add accounts on that server.',
                        { value0: accountRuntimeSentenceLabel }
                      )
                    : t(
                        'auto.components.settings.AccountsPane.3fe7862418',
                        "No managed Claude accounts for {{value0}}. Orca will use that environment's system default Claude login until you add one here.",
                        { value0: accountRuntimeSentenceLabel }
                      )}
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
      </SettingsGroup>
    </div>
  )
}
