import { openAppHttpLinkFromAnchor } from '@/lib/browser/navigation/app-http-link-open'
import { AlertTriangle, ExternalLink, X } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import { getManagedAccountPrimaryLabel } from '../../../../../../shared/agent-accounts/managed-account-display-names'
import { OpenAIIcon } from '../../../status-bar/accounts/provider-icons'
import { CodexLoginLinkNotice } from './CodexLoginLinkNotice'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { ACCOUNTS_SECTION_IDS, getAccountsCodexSearchEntries } from '../accounts-search'
import { renderCodexSystemDefaultButton } from './accounts-pane-codex-system-default'
import { AccountCardPlaceholder } from '../account-card'
import type { AccountsPaneSectionModel } from '../accounts-pane-types'
import { renderCodexAccountRow } from './accounts-pane-codex-account-row'
import { signInCodexAccountOnHost } from '@/runtime/provider-accounts/sign-in/runtime-host-account-sign-in-client'
import { HostAccountSignInPrompt } from '../sign-in/HostAccountSignInPrompt'
import {
  accountAdditionShownInPrompt,
  cancelAccountAddition,
  trackAccountAddition
} from '../sign-in/account-add-cancel-target'
import { ProviderSection } from '../ProviderSection'
import { getProviderAccountRuntime } from '../../../provider-accounts/provider-account-visibility'
import { getCodexAccountRuntimeLabel } from '../scope/accounts-pane-runtime'
import { getObservedCodexAccountPlan } from '@/lib/provider-accounts/observed-account-plans'
import { SavedAccountList } from '../provider-account-list'
import { orderedAccountList } from '../accounts-pane-order'

export function renderCodexAccountsSection(
  model: AccountsPaneSectionModel,
  t: Translate = translate,
  intlLocale?: string
): React.JSX.Element {
  const {
    accountRuntime,
    accountRuntimeSentenceLabel,
    accountRuntimeUnavailable,
    activeCodexAccountId,
    activeCodexAuthWarning,
    codexAction,
    codexConfigSync,
    codexConfigSyncWarning,
    isRemoteAccountScope,
    runCodexAccountAction,
    accountOwner,
    systemCodexMissingSignIn,
    visibleCodexAccounts,
    wslCapabilitiesLoading
  } = model
  const active = visibleCodexAccounts.find((account) => account.id === activeCodexAccountId)
  return (
    <ProviderSection
      key="codex-accounts"
      id={ACCOUNTS_SECTION_IDS.codex}
      icon={<OpenAIIcon size={18} />}
      status={
        active
          ? getManagedAccountPrimaryLabel(active)
          : t('accounts.managedData.system', 'System default')
      }
      error={
        activeCodexAuthWarning
          ? t('accounts.signInRequired', 'Sign in required')
          : codexConfigSyncWarning
            ? t('accounts.syncFailed', 'Settings sync failed')
            : null
      }
      action={
        <a
          href="https://orca.dev/docs/cli/reference#account-host-local-runtime"
          onClick={openAppHttpLinkFromAnchor}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground hover:underline rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {t('accounts.codex.deviceCode', 'Device code')}
          <ExternalLink aria-hidden="true" className="size-3" />
        </a>
      }
      add={{
        pending: codexAction === 'adding',
        disabled: codexAction !== 'idle' || wslCapabilitiesLoading || accountRuntimeUnavailable,
        onClick: () =>
          void runCodexAccountAction('adding', () =>
            trackAccountAddition('codex', accountOwner, () =>
              // Run remote login on the account owner rather than this device.
              accountOwner.kind === 'environment'
                ? signInCodexAccountOnHost(accountOwner)
                : window.api.codexAccounts.add({
                    runtime: accountRuntime.runtime,
                    wslDistro: accountRuntime.wslDistro
                  })
            )
          )
      }}
      title={t('auto.components.settings.AccountsPane.ef91cfa06b', 'Codex')}
    >
      <div aria-busy={codexAction !== 'idle'}>
        <SearchableSetting
          title={t('auto.components.settings.AccountsPane.bd16d363ed', 'Codex accounts')}
          description={t(
            'auto.components.settings.AccountsPane.d0d53b7eb0',
            'Manage which Codex account Orca uses for live rate limit fetching.'
          )}
          // Index every nested Codex control here so searches cannot render a matching header with an empty body.
          keywords={getAccountsCodexSearchEntries().flatMap((entry) => [
            entry.title,
            entry.description ?? '',
            ...(entry.keywords ?? [])
          ])}
          className="space-y-3 py-3"
        >
          {activeCodexAuthWarning ? (
            <div className="flex items-start gap-2 rounded-md bg-destructive/5 px-3 py-2 text-xs text-destructive">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              <span>
                {systemCodexMissingSignIn
                  ? t(
                      'auto.components.settings.AccountsPane.codexSystemDefaultNeedsSignIn',
                      'No Codex sign-in was found for {{value0}}.',
                      { value0: accountRuntimeSentenceLabel }
                    )
                  : activeCodexAccountId
                    ? t(
                        'auto.components.settings.AccountsPane.75ca9b718e',
                        'Codex reported that the active account needs a fresh sign-in. Re-authenticate it before starting new Codex sessions.'
                      )
                    : t(
                        'auto.components.settings.AccountsPane.e4a28e8894',
                        'Codex reported that the {{value0}} login needs a fresh sign-in. Sign in again before starting new Codex sessions.',
                        { value0: accountRuntimeSentenceLabel }
                      )}
              </span>
            </div>
          ) : null}
          {codexConfigSyncWarning ? (
            <div className="flex items-start gap-2 rounded-md bg-destructive/5 px-3 py-2 text-xs text-destructive">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              <span>
                {codexConfigSyncWarning === 'managed-home-unavailable'
                  ? t(
                      'auto.components.settings.AccountsPane.codexConfigSyncManagedHomeUnavailable',
                      'Orca could not read this account’s Codex files just now, so settings may not be syncing. This usually clears on its own — antivirus or a backup tool briefly locks them.'
                    )
                  : codexConfigSyncWarning === 'missing-source'
                    ? t(
                        'auto.components.settings.AccountsPane.codexConfigSyncMissingSource',
                        'Codex is still using the settings it last synced because {{value0}} is missing. Restore that file to resume syncing.',
                        { value0: codexConfigSync?.systemConfigPath ?? '' }
                      )
                    : codexConfigSyncWarning === 'blank-source'
                      ? t(
                          'auto.components.settings.AccountsPane.codexConfigSyncBlankSource',
                          'Codex is still using the settings it last synced because {{value0}} is empty. That is expected while a synced folder finishes downloading.',
                          { value0: codexConfigSync?.systemConfigPath ?? '' }
                        )
                      : t(
                          'auto.components.settings.AccountsPane.codexConfigSyncUnreadableSource',
                          "Codex is still using the settings it last synced because {{value0}} could not be read. Check that file's permissions.",
                          { value0: codexConfigSync?.systemConfigPath ?? '' }
                        )}
              </span>
            </div>
          ) : null}
          {/* Follow the running addition; hide Cancel only when its server prompt already offers it. */}
          {codexAction === 'adding' && !accountAdditionShownInPrompt('codex', accountOwner) ? (
            <Button
              variant="ghost"
              size="xs"
              onClick={() =>
                void cancelAccountAddition('codex', () =>
                  window.api.codexAccounts.cancelPendingLogin()
                )
              }
              className="gap-1.5"
            >
              <X />
              {t('auto.components.settings.AccountsPane.dbb9626ed1', 'Cancel')}
            </Button>
          ) : null}
          {/* Local login links cannot describe the selected server’s sign-in. */}
          {isRemoteAccountScope ? (
            <HostAccountSignInPrompt
              owner={accountOwner}
              provider="codex"
              hostLabel={accountRuntimeSentenceLabel}
            />
          ) : (
            <CodexLoginLinkNotice />
          )}

          <div className="space-y-2">
            {renderCodexSystemDefaultButton(model, t)}
            <SavedAccountList
              {...orderedAccountList(
                model.accountOrder,
                'codex',
                model.codexAccounts.accounts,
                visibleCodexAccounts,
                codexAction !== 'idle' || accountRuntimeUnavailable || wslCapabilitiesLoading
              )}
              resetKey={`${accountOwner.kind}:${accountOwner.kind === 'environment' ? accountOwner.environmentId : 'local'}:${accountRuntime.runtime}:${accountRuntime.wslDistro ?? ''}`}
              t={t}
              getSearchText={(account) => {
                const plan = getObservedCodexAccountPlan(
                  model.codexAccountUsage,
                  account,
                  getProviderAccountRuntime(account)
                )
                return [
                  account.email,
                  account.displayName,
                  account.workspaceLabel,
                  account.id,
                  plan,
                  getCodexAccountRuntimeLabel(account, accountRuntime.label)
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
                renderCodexAccountRow(account, model, t, intlLocale, handle)
              }
            />
          </div>
        </SearchableSetting>
      </div>
    </ProviderSection>
  )
}
