import { AlertTriangle } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import { OpenAIIcon } from '../../../status-bar/accounts/provider-icons'
import { renderCodexSystemDefaultButton } from './accounts-pane-codex-system-default'
import { AccountCardPlaceholder } from '../account-card'
import type { AccountsPaneSectionModel } from '../accounts-pane-types'
import { renderCodexAccountRow } from './accounts-pane-codex-account-row'
import { AccountProvider, useAccountFilter } from '../account-provider'
import { AccountRosterStatus } from '../account-roster-status'
import { managedProviderSummary } from '../managed-provider-summary'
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
  return <CodexAccounts key="codex-accounts" model={model} t={t} intlLocale={intlLocale} />
}

function CodexAccounts({
  model,
  t,
  intlLocale
}: {
  model: AccountsPaneSectionModel
  t: Translate
  intlLocale?: string
}) {
  const name = 'Codex'
  const { query, match } = useAccountFilter(name)
  const summary = managedProviderSummary(model, 'codex', t)
  const searchText = (account: AccountsPaneSectionModel['visibleCodexAccounts'][number]) => {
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
  }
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
    accountOwner,
    runCodexAccountAction,
    systemCodexMissingSignIn,
    visibleCodexAccounts,
    wslCapabilitiesLoading
  } = model
  const activeCodexAccount = activeCodexAccountId
    ? (visibleCodexAccounts.find((account) => account.id === activeCodexAccountId) ?? null)
    : null
  const systemLabel = t('auto.components.settings.AccountsPane.f2a265f8c7', 'System default')
  const showSystem = match(
    systemLabel,
    model.systemCodexIdentity?.email,
    model.systemCodexIdentity?.workspaceLabel
  )
  return (
    <AccountProvider
      id="accounts-codex"
      name={name}
      count={summary.count}
      current={summary.current}
      limits={summary.limits}
      matches={showSystem}
      matchedCount={
        query
          ? visibleCodexAccounts.filter((account) => match(searchText(account))).length
          : undefined
      }
      title={
        <span className="flex items-center gap-2">
          <OpenAIIcon size={16} />
          {t('auto.components.settings.AccountsPane.ef91cfa06b', 'Codex')}
        </span>
      }
    >
      <div
        data-settings-search-title={t(
          'auto.components.settings.AccountsPane.bd16d363ed',
          'Codex accounts'
        )}
        className="@container"
      >
        {activeCodexAuthWarning ? (
          <div className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive">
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
                      'Sign in to Codex again on {{value0}} before starting new sessions.',
                      { value0: accountRuntimeSentenceLabel }
                    )}
            </span>
          </div>
        ) : null}
        {codexConfigSyncWarning ? (
          <div className="flex items-start justify-between gap-2 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive">
            <div className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              <span>
                {codexConfigSyncWarning === 'managed-home-unreadable'
                  ? t(
                      'auto.components.settings.AccountsPane.codexConfigSyncManagedHomeUnreadable',
                      'Orca cannot read this account’s Codex sign-in for this user. Sign in again to reconnect it.'
                    )
                  : codexConfigSyncWarning === 'managed-home-unavailable'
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
            {codexConfigSyncWarning === 'managed-home-unreadable' &&
            !isRemoteAccountScope &&
            activeCodexAccount ? (
              <Button
                type="button"
                size="toolbar"
                variant="outline"
                className="shrink-0"
                disabled={codexAction !== 'idle' || accountRuntimeUnavailable}
                onClick={() => {
                  void runCodexAccountAction(
                    `reauth:${activeCodexAccount.id}`,
                    () =>
                      window.api.codexAccounts.reauthenticate({
                        accountId: activeCodexAccount.id
                      }),
                    getProviderAccountRuntime(activeCodexAccount)
                  )
                }}
              >
                {t('accounts.codex.signInAgain', 'Sign in again')}
              </Button>
            ) : null}
          </div>
        ) : null}
        {!summary.loaded ? (
          <AccountRosterStatus model={model} />
        ) : (
          <>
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
              getSearchText={searchText}
              emptyState={
                <AccountCardPlaceholder>
                  {isRemoteAccountScope
                    ? t(
                        'auto.components.settings.AccountsPane.remoteEmptyCodexAccounts',
                        'No managed Codex accounts on {{value0}}. It uses its system default Codex login; add accounts on that server.',
                        { value0: accountRuntimeSentenceLabel }
                      )
                    : t(
                        'auto.components.settings.AccountsPane.b4c9450319',
                        "No managed Codex accounts for {{value0}}. Orca will use that environment's system default Codex login until you add one here.",
                        { value0: accountRuntimeSentenceLabel }
                      )}
                </AccountCardPlaceholder>
              }
              renderAccount={(account, handle) =>
                renderCodexAccountRow(account, model, t, intlLocale, handle)
              }
            />
            {showSystem && renderCodexSystemDefaultButton(model, t)}
          </>
        )}
      </div>
    </AccountProvider>
  )
}
