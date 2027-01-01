import { AlertTriangle } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { OpenAIIcon } from '../../../status-bar/accounts/provider-icons'
import {
  CodexSignInAgain,
  codexAccountProblem,
  readCodexAccountSignIn
} from './codex-sign-in-again'
import { cliLoginLabel } from '#shared/agent-accounts/cli-login-label'
import { getManagedAccountPrimaryLabel } from '#shared/agent-accounts/managed-account-display-names'
import {
  CodexHiddenDuplicateCliLoginNotice,
  codexAlsoCliLoginLabel,
  codexSystemDefaultDuplicate,
  codexSystemDefaultHint,
  codexSystemDefaultIsShown,
  codexSystemDefaultSignIn,
  renderCodexSystemDefaultButton
} from './accounts-pane-codex-system-default'
import type { AccountsPaneSectionModel } from '../accounts-pane-types'
import { renderCodexAccountRow } from './accounts-pane-codex-account-row'
import { AccountProvider, useAccountFilter } from '../account-provider'
import { AccountRosterStatus } from '../account-roster-status'
import { managedProviderSummary } from '../managed-provider-summary'
import { getProviderAccountRuntime } from '../../../provider-accounts/provider-account-visibility'
import { getCodexAccountRuntimeLabel, joinAccountDetails } from '../scope/accounts-pane-runtime'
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
    accountRuntimeUnavailable,
    codexAction,
    codexConfigSync,
    codexConfigSyncWarning,
    accountOwner,
    visibleCodexAccounts,
    wslCapabilitiesLoading
  } = model
  const systemLabel = cliLoginLabel('codex', t)
  const accountInUse = visibleCodexAccounts.find(({ id }) => id === summary.accountId)
  const signInAgain =
    accountInUse && readCodexAccountSignIn(accountInUse, model).needsSignIn ? (
      <CodexSignInAgain
        account={accountInUse}
        identity={joinAccountDetails([name, summary.current])}
        problem={codexAccountProblem(accountInUse, true, t, intlLocale)}
        model={model}
      />
    ) : (
      codexSystemDefaultSignIn(model, t)
    )
  const ordered = orderedAccountList(
    model.accountOrder,
    'codex',
    model.codexAccounts.accounts,
    visibleCodexAccounts,
    codexAction !== 'idle' || accountRuntimeUnavailable || wslCapabilitiesLoading,
    ({ id }) => id !== summary.accountId && model.pausedAccounts?.isPaused('codex', id) === true
  )
  const duplicate = codexSystemDefaultDuplicate(model, ordered.accounts)
  const alsoCliLoginLabel = duplicate.mergedIntoSavedAccountId
    ? codexAlsoCliLoginLabel(model, t)
    : null
  const showSystem =
    codexSystemDefaultIsShown(model, ordered.accounts) &&
    match(systemLabel, model.systemCodexIdentity?.email, model.systemCodexIdentity?.workspaceLabel)
  const hiddenDuplicateAccount = duplicate.hideSystemDefaultRow ? duplicate.duplicateAccount : null
  const showHiddenDuplicateNotice =
    hiddenDuplicateAccount !== null &&
    match(
      systemLabel,
      model.systemCodexIdentity?.email,
      model.systemCodexIdentity?.workspaceLabel,
      getManagedAccountPrimaryLabel(hiddenDuplicateAccount)
    )
  return (
    <AccountProvider
      id="accounts-codex"
      name={name}
      count={summary.count}
      current={summary.current}
      currentHint={
        summary.systemActive ? (alsoCliLoginLabel ?? codexSystemDefaultHint(model, t)) : undefined
      }
      limits={signInAgain ? null : summary.limits}
      signInAgain={signInAgain}
      shortSignIn={model.systemCodexMissingSignIn}
      matches={showSystem || showHiddenDuplicateNotice}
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
        {codexConfigSyncWarning ? (
          <div className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive">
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
        {!summary.loaded ? (
          <AccountRosterStatus model={model} />
        ) : (
          <>
            <SavedAccountList
              {...ordered}
              resetKey={`${accountOwner.kind}:${accountOwner.kind === 'environment' ? accountOwner.environmentId : 'local'}:${accountRuntime.runtime}:${accountRuntime.wslDistro ?? ''}`}
              t={t}
              getSearchText={searchText}
              renderAccount={(account, handle) =>
                renderCodexAccountRow(
                  account,
                  model,
                  t,
                  intlLocale,
                  handle,
                  account.id === duplicate.mergedIntoSavedAccountId ? alsoCliLoginLabel : null
                )
              }
            />
            {showSystem && renderCodexSystemDefaultButton(model, t)}
            {showHiddenDuplicateNotice &&
              hiddenDuplicateAccount &&
              model.setShowDuplicateCodexCliLogin && (
                <CodexHiddenDuplicateCliLoginNotice
                  account={hiddenDuplicateAccount}
                  onShow={() => model.setShowDuplicateCodexCliLogin?.(true)}
                  t={t}
                />
              )}
          </>
        )}
      </div>
    </AccountProvider>
  )
}
