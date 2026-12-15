import { LogIn } from 'lucide-react'
import { LoadingSpinner } from '../../../ui/LoadingSpinner'
import { Switch } from '@/components/ui/switch'
import { setCodexAutoUseExpiringReset } from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import type {
  CodexExpiringResetStatus,
  CodexRateLimitAccountsState
} from '../../../../../../shared/agent-accounts/managed-account-types'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { getCodexAccountDisplayDetail } from '../../../../../../shared/agent-accounts/codex-account-display-label'
import { selectCodexProviderAccount } from '@/runtime/provider-accounts/observations/runtime-provider-account-selection'
import { signInCodexAccountOnHost } from '@/runtime/provider-accounts/sign-in/runtime-host-account-sign-in-client'
import { isCodexUsageSignInRequired } from '../../../../../../shared/agent-accounts/codex/codex-auth-errors'
import { getCodexAccountAuthWarning } from '../../../../../../shared/agent-accounts/codex/codex-account-auth-warning'
import {
  getProviderAccountRuntime,
  providerAccountIsActiveInView
} from '../../../provider-accounts/provider-account-visibility'
import {
  formatAccountTimestamp,
  getCodexAccountRuntimeLabel,
  joinAccountDetails
} from '../scope/accounts-pane-runtime'
import { renameTargetFor, type AccountsPaneSectionModel } from '../accounts-pane-types'
import { getManagedAccountPrimaryLabel } from '../../../../../../shared/agent-accounts/managed-account-display-names'
import { Button } from '../../../ui/button'
import { AccountNameInlineEdit } from '../account-name-inline-edit'
import { AccountRowMoreMenu } from '../account-row-more-menu'
import { AccountCard, AccountCardTag } from '../account-card'
import { AccountCardUsage, AccountUsageDetails, canOfferAccountReset } from '../account-card-usage'
import { getObservedAccountUsage } from '../../../../../../shared/agent-usage/rate-limits/account-usage-observations'
import { getObservedCodexAccountPlan } from '@/lib/provider-accounts/observed-account-plans'

function expiringResetResultText(status: CodexExpiringResetStatus, t: Translate): string {
  switch (status) {
    case 'reset':
      return t('accounts.codex.autoResetApplied', 'Free reset applied.')
    case 'nothingToReset':
      return t('accounts.codex.autoResetDidNothing', 'Codex reported no usage to reset.')
    case 'noCredit':
    case 'alreadyRedeemed':
    case 'offerChanged':
      return t('accounts.codex.autoResetOfferChanged', 'The free reset is no longer available.')
    case 'retrying':
      return t(
        'accounts.codex.autoResetUnconfirmed',
        'The last automatic attempt could not be verified.'
      )
  }
}

export function renderCodexAccountRow(
  account: CodexRateLimitAccountsState['accounts'][number],
  model: AccountsPaneSectionModel,
  t: Translate = translate,
  intlLocale?: string,
  orderHandle?: React.ReactNode
): React.JSX.Element {
  const {
    accountRuntime,
    accountRuntimeUnavailable,
    accountVisibilityOptions,
    activeCodexAccountId,
    codexAccountUsage,
    codexAccounts,
    codexAction,
    codexRateLimits,
    codexRateLimitTarget,
    isRemoteAccountScope,
    renameAccount,
    renameTarget,
    runCodexAccountAction,
    setRemoveCodexTarget,
    setRenameTarget,
    accountOwner,
    usageActions
  } = model
  const isActive = providerAccountIsActiveInView(
    account,
    codexAccounts,
    accountRuntime,
    accountVisibilityOptions
  )
  // Desktop rate-limit polls cannot describe remote-owned account auth.
  const accountAuthWarning = isRemoteAccountScope
    ? null
    : getCodexAccountAuthWarning({
        limits: codexRateLimits,
        target: codexRateLimitTarget,
        runtime: accountRuntime,
        activeAccountId: activeCodexAccountId,
        accountId: account.id
      })
  const needsReauthentication = Boolean(accountAuthWarning)
  const accountRuntimeView = getProviderAccountRuntime(account)
  const pauseControl = accountRuntimeView.runtime === 'host' ? model.pausedAccounts : undefined
  const isPaused = pauseControl?.isPaused('codex', account.id) === true
  const accountDetail = getCodexAccountDisplayDetail(account, codexAccounts.accounts)
  const observedReading = needsReauthentication
    ? null
    : getObservedAccountUsage(codexAccountUsage, { accountId: account.id, ...accountRuntimeView })
  const rowNeedsSignIn =
    needsReauthentication ||
    (observedReading !== null &&
      observedReading.status === 'error' &&
      isCodexUsageSignInRequired(observedReading))
  const reading = rowNeedsSignIn ? null : observedReading
  const plan = getObservedCodexAccountPlan(codexAccountUsage, account, accountRuntimeView)
  const accountLabel = getManagedAccountPrimaryLabel(account)
  const isEditing = renameTarget?.provider === 'codex' && renameTarget.id === account.id
  const isRenaming = model.renamingAccountKeys.has(`codex:${account.id}`)
  const codexReset = usageActions?.codexReset
  const resetMatchesThisRow =
    codexReset?.redeemingAccountId === undefined
      ? isActive && accountRuntimeView.runtime !== 'wsl'
      : codexReset.redeemingAccountId === account.id
  const isResetRedeemingHere = Boolean(codexReset?.isRedeeming && resetMatchesThisRow)
  const isResetFailedHere = Boolean(codexReset?.failed && resetMatchesThisRow)
  const canOfferResetHere = Boolean(
    codexReset &&
    !codexReset.isRedeeming &&
    canOfferAccountReset({
      reading,
      isActive,
      isWsl: accountRuntimeView.runtime === 'wsl',
      canRedeemReset: codexReset.canRedeem
    })
  )
  const resetAction =
    codexReset && (canOfferResetHere || isResetRedeemingHere || isResetFailedHere)
      ? {
          canRedeem: canOfferResetHere,
          creditCount: codexReset.creditCount,
          isRedeeming: isResetRedeemingHere,
          failed: isResetFailedHere,
          onReset: () => codexReset.onReset(account.id)
        }
      : null
  const isReauthing = codexAction === `reauth:${account.id}`
  const isRemoving = codexAction === `remove:${account.id}`
  const isBusy = codexAction !== 'idle' || accountRuntimeUnavailable
  const clearRenameTarget = (): void =>
    setRenameTarget((current) =>
      current?.provider === 'codex' && current.id === account.id ? null : current
    )

  const subtitle = joinAccountDetails([
    account.displayName ? account.email : null,
    accountDetail,
    plan,
    needsReauthentication
      ? t(
          'auto.components.settings.AccountsPane.3d245ef7d9',
          'Codex reported this sign-in is out of date'
        )
      : null
  ])
  const runtimeLabel = getCodexAccountRuntimeLabel(account, accountRuntime.label)
  const identity = joinAccountDetails([
    'Codex',
    accountLabel,
    account.displayName ? account.email : null,
    accountDetail,
    model.isRemoteAccountScope && accountRuntimeView.runtime === 'wsl'
      ? accountRuntime.label
      : null,
    runtimeLabel
  ])
  const lastSignedInTitle = account.lastAuthenticatedAt
    ? t('accounts.lastSignedInTooltip', 'Last signed in: {{value0}}', {
        value0: formatAccountTimestamp(account.lastAuthenticatedAt, intlLocale)
      })
    : undefined

  const signInAgainLabel = t('accounts.codex.signInAgain', 'Sign in again')
  const reauthenticate = (): Promise<void> =>
    runCodexAccountAction(
      `reauth:${account.id}`,
      () =>
        accountOwner.kind === 'environment'
          ? signInCodexAccountOnHost(accountOwner, account.id)
          : window.api.codexAccounts.reauthenticate({
              accountId: account.id
            }),
      getProviderAccountRuntime(account)
    )

  const selectAccount =
    rowNeedsSignIn && observedReading?.usageMetadata?.failureKind !== 'stale-token'
      ? undefined
      : () => {
          void runCodexAccountAction(
            `select:${account.id}`,
            () =>
              selectCodexProviderAccount(accountOwner, {
                accountId: account.id,
                ...accountRuntimeView
              }),
            accountRuntimeView
          )
        }

  return (
    <AccountCard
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
              void renameAccount(renameTargetFor('codex', account, accountRuntimeView), displayName)
            }}
          />
        ) : (
          accountLabel
        )
      }
      orderHandle={orderHandle}
      stackActions={rowNeedsSignIn}
      label={identity}
      selecting={codexAction === `select:${account.id}`}
      tags={
        accountRuntimeView.runtime === 'wsl' ? (
          <AccountCardTag tone="runtime">{runtimeLabel}</AccountCardTag>
        ) : undefined
      }
      active={isActive}
      paused={isPaused}
      editing={isEditing}
      renaming={isRenaming}
      attention={
        needsReauthentication &&
        t('auto.components.settings.AccountsPane.589eba1eee', 'Needs re-auth')
      }
      detail={subtitle}
      info={
        <>
          {lastSignedInTitle && <div className="text-muted-foreground">{lastSignedInTitle}</div>}
          {rowNeedsSignIn ? (
            <div>{t('auto.components.settings.AccountsPane.93c47b333a', 'Needs sign-in')}</div>
          ) : (
            <AccountUsageDetails limits={reading} />
          )}
        </>
      }
      usage={
        rowNeedsSignIn ? undefined : (
          <AccountCardUsage
            provider="codex"
            reading={reading}
            isRefreshing={usageActions?.refreshingCodex === true}
            onRefresh={usageActions?.refreshCodex}
            refreshDisabled={accountRuntimeUnavailable}
            reset={resetAction}
            t={t}
          />
        )
      }
      onSelect={selectAccount}
      selectDisabled={isBusy}
      footer={
        typeof account.autoUseExpiringReset !== 'boolean' &&
        typeof account.autoUseResetOnLowQuota !== 'boolean' ? undefined : (
          <div className="flex flex-col gap-3">
            {(
              [
                {
                  policy: 'expiry',
                  enabled: account.autoUseExpiringReset,
                  status: account.expiringResetStatus,
                  title: t(
                    'accounts.codex.autoUseExpiringReset',
                    'Use expiring free resets automatically'
                  ),
                  description: t(
                    'accounts.codex.autoUseExpiringResetDescription',
                    'Uses a free reset in its last 30 minutes while this account is active.'
                  )
                },
                {
                  policy: 'low-quota',
                  enabled: account.autoUseResetOnLowQuota,
                  status: account.lowQuotaResetStatus,
                  title: t(
                    'accounts.codex.autoUseLowQuotaReset',
                    'Use a free reset at 1% remaining'
                  ),
                  description: t(
                    'accounts.codex.autoUseLowQuotaResetDescription',
                    'While this account is selected, uses a free reset when its session or weekly limit has 1% or less remaining.'
                  )
                }
              ] as const
            ).map(
              (setting) =>
                typeof setting.enabled === 'boolean' && (
                  <label key={setting.policy} className="flex items-center justify-between gap-3">
                    <span className="flex min-w-0 flex-col gap-0.5">
                      <span className="text-xs font-medium">{setting.title}</span>
                      <span className="text-2xs text-muted-foreground">{setting.description}</span>
                      {setting.enabled && setting.status ? (
                        <span className="text-2xs text-muted-foreground" role="status">
                          {expiringResetResultText(setting.status, t)}
                        </span>
                      ) : null}
                    </span>
                    <Switch
                      checked={setting.enabled}
                      disabled={isBusy}
                      onCheckedChange={(enabled) => {
                        void runCodexAccountAction(
                          `auto-reset:${account.id}`,
                          () =>
                            setCodexAutoUseExpiringReset(accountOwner, {
                              accountId: account.id,
                              enabled,
                              ...(setting.policy === 'low-quota' ? { policy: setting.policy } : {})
                            }),
                          getProviderAccountRuntime(account)
                        )
                      }}
                    />
                  </label>
                )
            )}
          </div>
        )
      }
      actions={
        <>
          {rowNeedsSignIn ? (
            <Button
              type="button"
              size="toolbar"
              variant="outline"
              aria-label={`${signInAgainLabel} · ${identity}`}
              disabled={isBusy}
              onClick={(event) => {
                event.stopPropagation()
                void reauthenticate()
              }}
            >
              {isReauthing ? (
                <LoadingSpinner className="size-3.5" />
              ) : (
                <LogIn className="@max-[250px]:hidden" />
              )}
              {signInAgainLabel}
            </Button>
          ) : null}
          <AccountRowMoreMenu
            reapply={
              isActive && selectAccount
                ? { disabled: isBusy || isEditing, onSelect: selectAccount }
                : undefined
            }
            accountLabel={
              account.displayName || accountRuntimeView.runtime === 'wsl' || accountDetail
                ? identity
                : accountLabel
            }
            t={t}
            rename={{
              disabled: isRemoving,
              pending: isRenaming,
              onRename: () => setRenameTarget(renameTargetFor('codex', account, accountRuntimeView))
            }}
            signInAgain={
              rowNeedsSignIn
                ? undefined
                : {
                    label: signInAgainLabel,
                    disabled: isBusy,
                    pending: isReauthing,
                    onSignInAgain: () => void reauthenticate()
                  }
            }
            pause={
              pauseControl
                ? {
                    paused: isPaused,
                    disabled: isRemoving,
                    onToggle: () => pauseControl.toggle('codex', account.id)
                  }
                : undefined
            }
            remove={{
              label: t('accounts.rowMenu.remove', 'Remove…'),
              disabled: isBusy,
              onRemove: () =>
                setRemoveCodexTarget({
                  id: account.id,
                  runtime: getProviderAccountRuntime(account)
                })
            }}
          />
        </>
      }
    />
  )
}
