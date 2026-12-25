import type { ClaudeRateLimitAccountsState } from '../../../../../../shared/agent-accounts/managed-account-types'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { selectClaudeProviderAccount } from '@/runtime/provider-accounts/observations/runtime-provider-account-selection'
import { signInClaudeAccountOnHost } from '@/runtime/provider-accounts/sign-in/runtime-host-account-sign-in-client'
import {
  getProviderAccountRuntime,
  providerAccountIsActiveInView
} from '../../../provider-accounts/provider-account-visibility'
import { renameTargetFor, type AccountsPaneSectionModel } from '../accounts-pane-types'
import { canOfferClaudeSignInLink, withCopiedClaudeLink } from './claude-sign-in-link-menu'
import { claudeAccountRowCopy } from './claude-account-row-copy'
import { ClaudeAccountRowActions } from './claude-account-row-actions'
import { accountResetAction } from '../account-reset-action'
import { AccountNameInlineEdit } from '../account-name-inline-edit'
import { AccountCard, AccountCardTag } from '../account-card'
import { AccountCardUsage, AccountUsageDetails } from '../account-card-usage'
import { AccountUsageDiagnosticDetails } from '../account-usage-diagnostic-details'
import { getObservedAccountUsage } from '../../../../../../shared/agent-usage/rate-limits/account-usage-observations'
import { getObservedAccountPlan } from '@/lib/provider-accounts/observed-account-plans'

export function renderClaudeAccountRow(
  account: ClaudeRateLimitAccountsState['accounts'][number],
  model: AccountsPaneSectionModel,
  t: Translate = translate,
  intlLocale?: string,
  orderHandle?: React.ReactNode
): React.JSX.Element {
  const {
    accountOwner,
    accountRuntime,
    accountRuntimeUnavailable,
    accountVisibilityOptions,
    claudeAccountUsage,
    claudeAccounts,
    claudeAction,
    isRemoteAccountScope,
    renameAccount,
    renameTarget,
    renamingAccountKeys,
    runClaudeAccountAction,
    setRemoveClaudeTarget,
    setRenameTarget,
    usageActions
  } = model
  const isActive = providerAccountIsActiveInView(
    account,
    claudeAccounts,
    accountRuntime,
    accountVisibilityOptions
  )
  const isReauthing = claudeAction === `reauth:${account.id}`
  const isRemoving = claudeAction === `remove:${account.id}`
  const isBusy = claudeAction !== 'idle' || accountRuntimeUnavailable
  const isEditing = renameTarget?.provider === 'claude' && renameTarget.id === account.id
  const isRenaming = renamingAccountKeys.has(`claude:${account.id}`)
  const accountRuntimeView = getProviderAccountRuntime(account)
  const pauseControl = accountRuntimeView.runtime === 'host' ? model.pausedAccounts : undefined
  const isPaused = pauseControl?.isPaused('claude', account.id) === true
  const clearRenameTarget = (): void =>
    setRenameTarget((current) =>
      current?.provider === 'claude' && current.id === account.id ? null : current
    )
  const observedReading = getObservedAccountUsage(claudeAccountUsage, {
    accountId: account.id,
    ...accountRuntimeView
  })
  const reading = account.needsSignIn ? null : observedReading
  const plan = getObservedAccountPlan(claudeAccountUsage, account.id, accountRuntimeView)
  const resetAction = accountResetAction({
    reset: usageActions?.claudeReset,
    accountId: account.id,
    reading,
    isActive,
    isWsl: accountRuntimeView.runtime === 'wsl'
  })
  const copy = claudeAccountRowCopy({
    account,
    plan,
    scopeRuntimeLabel: accountRuntime.label,
    isRemoteScope: isRemoteAccountScope,
    t,
    intlLocale
  })
  const reauthenticate = (copyLink: boolean): Promise<void> =>
    runClaudeAccountAction(
      `reauth:${account.id}`,
      () =>
        // A server's login runs there; its prompt in this section relays the link and code.
        accountOwner.kind === 'environment'
          ? signInClaudeAccountOnHost(accountOwner, account.id)
          : withCopiedClaudeLink(
              copyLink,
              window.api.claudeAccounts.reauthenticate({
                accountId: account.id,
                copyLink
              })
            ),
      accountRuntimeView
    )

  const needsSignIn = account.needsSignIn === true
  const selectAccount = needsSignIn
    ? undefined
    : () => {
        void runClaudeAccountAction(
          `select:${account.id}`,
          () =>
            selectClaudeProviderAccount(accountOwner, {
              accountId: account.id,
              ...accountRuntimeView
            }),
          accountRuntimeView
        )
      }

  return (
    <AccountCard
      accountId={account.id}
      key={account.id}
      title={
        isEditing ? (
          <AccountNameInlineEdit
            displayName={account.displayName ?? null}
            fallbackLabel={account.email}
            t={t}
            onCancel={clearRenameTarget}
            onSave={(displayName) => {
              clearRenameTarget()
              void renameAccount(
                renameTargetFor('claude', account, accountRuntimeView),
                displayName
              )
            }}
          />
        ) : (
          copy.name
        )
      }
      orderHandle={orderHandle}
      stackActions={needsSignIn}
      label={copy.identity}
      selecting={claudeAction === `select:${account.id}`}
      tags={
        accountRuntimeView.runtime === 'wsl' ? (
          <AccountCardTag tone="runtime">{copy.runtimeLabel}</AccountCardTag>
        ) : undefined
      }
      active={isActive}
      paused={isPaused}
      editing={isEditing}
      renaming={isRenaming}
      detail={copy.subtitle}
      info={
        <>
          {copy.lastSignedIn && <div className="text-muted-foreground">{copy.lastSignedIn}</div>}
          {copy.mismatchedLogin ? (
            <div>
              {t(
                'accounts.claude.signedInAsOtherInfo',
                'Needs attention · Signed in as {{value0}} instead',
                { value0: copy.mismatchedLogin }
              )}
            </div>
          ) : needsSignIn ? (
            <>
              <div>{t('auto.components.settings.AccountsPane.93c47b333a', 'Needs sign-in')}</div>
              <AccountUsageDiagnosticDetails limits={observedReading} />
            </>
          ) : (
            <AccountUsageDetails limits={reading} />
          )}
        </>
      }
      usage={
        account.needsSignIn ? undefined : (
          <AccountCardUsage
            provider="claude"
            reading={reading}
            isRefreshing={usageActions?.refreshingClaude === true}
            paused={isPaused}
            onRefresh={usageActions?.refreshClaude}
            refreshDisabled={accountRuntimeUnavailable}
            unreadAccountId={
              !isRemoteAccountScope && accountRuntimeView.runtime === 'host'
                ? account.id
                : undefined
            }
            reset={resetAction}
            t={t}
          />
        )
      }
      onSelect={selectAccount}
      selectDisabled={isBusy}
      actions={
        <ClaudeAccountRowActions
          identity={copy.identity}
          signIn={{
            required: needsSignIn,
            disabled: isBusy,
            pending: isReauthing,
            onSignIn: () => void reauthenticate(false)
          }}
          signInLink={
            canOfferClaudeSignInLink(accountRuntimeView.runtime)
              ? {
                  disabled: isRemoteAccountScope || isBusy,
                  onCopyLink: () => void reauthenticate(true)
                }
              : undefined
          }
          menu={{
            accountLabel: copy.menuLabel,
            reapply:
              isActive && selectAccount
                ? { disabled: isBusy || isEditing, onSelect: selectAccount }
                : undefined,
            rename: {
              disabled: isRemoving,
              pending: isRenaming,
              onRename: () =>
                setRenameTarget(renameTargetFor('claude', account, accountRuntimeView))
            },
            pause: pauseControl
              ? {
                  paused: isPaused,
                  disabled: isRemoving,
                  onToggle: () => pauseControl.toggle('claude', account.id)
                }
              : undefined,
            remove: {
              label: t('accounts.rowMenu.remove', 'Remove…'),
              disabled: isBusy,
              onRemove: () => setRemoveClaudeTarget({ id: account.id, runtime: accountRuntimeView })
            }
          }}
          t={t}
        />
      }
    />
  )
}
