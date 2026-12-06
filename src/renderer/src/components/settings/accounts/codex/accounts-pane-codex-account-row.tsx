import { RefreshCw, Trash2 } from 'lucide-react'
import type { CodexRateLimitAccountsState } from '../../../../../../shared/agent-accounts/managed-account-types'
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
import type { AccountsPaneSectionModel } from '../accounts-pane-types'
import { getManagedAccountPrimaryLabel } from '../../../../../../shared/agent-accounts/managed-account-display-names'
import { AccountRenameButton, renameTargetFor } from '../account-rename-button'
import { AccountPauseButton } from '../account-pause-button'
import { AccountCard, AccountCardTag } from '../account-card'
import { AccountCardUsage, canOfferAccountReset } from '../account-card-usage'
import { AccountRowActionButton } from '../provider-account-list'
import { getObservedAccountUsage } from '../../../../../../shared/agent-usage/rate-limits/account-usage-observations'
import { getObservedCodexAccountPlan } from '@/lib/provider-accounts/observed-account-plans'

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

  const subtitle = joinAccountDetails([
    accountDetail,
    plan,
    account.displayName ? account.email : null,
    needsReauthentication
      ? t(
          'auto.components.settings.AccountsPane.3d245ef7d9',
          'Codex reported this sign-in is out of date'
        )
      : null
  ])
  const lastSignedInTitle = account.lastAuthenticatedAt
    ? t('accounts.lastSignedInTooltip', 'Last signed in: {{value0}}', {
        value0: formatAccountTimestamp(account.lastAuthenticatedAt, intlLocale)
      })
    : undefined

  return (
    <AccountCard
      key={account.id}
      title={getManagedAccountPrimaryLabel(account)}
      orderHandle={orderHandle}
      tags={
        <AccountCardTag tone="runtime">
          {getCodexAccountRuntimeLabel(account, accountRuntime.label)}
        </AccountCardTag>
      }
      active={isActive}
      paused={isPaused}
      attention={
        needsReauthentication &&
        t('auto.components.settings.AccountsPane.589eba1eee', 'Needs re-auth')
      }
      detail={
        subtitle ? (
          <span className="truncate" title={subtitle}>
            {subtitle}
          </span>
        ) : undefined
      }
      tooltip={lastSignedInTitle}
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
      onSelect={() => {
        const accountRuntimeView = getProviderAccountRuntime(account)
        void runCodexAccountAction(
          `select:${account.id}`,
          () =>
            selectCodexProviderAccount(accountOwner, {
              accountId: account.id,
              ...accountRuntimeView
            }),
          accountRuntimeView
        )
      }}
      selectDisabled={isBusy}
      actions={
        <>
          {/* Keep maintenance actions lighter so account selection remains primary in dense lists. */}
          {pauseControl ? (
            <AccountPauseButton
              paused={isPaused}
              disabled={isRemoving}
              onToggle={() => pauseControl.toggle('codex', account.id)}
              t={t}
            />
          ) : null}
          <AccountRenameButton
            t={t}
            disabled={isRemoving}
            pending={model.renamingAccountKeys.has(`codex:${account.id}`)}
            onRename={() =>
              setRenameTarget(renameTargetFor('codex', account, getProviderAccountRuntime(account)))
            }
          />
          <AccountRowActionButton
            icon={<RefreshCw className="size-3.5" />}
            label={t('auto.components.settings.AccountsPane.8a0f870153', 'Re-authenticate')}
            onClick={(event) => {
              event.stopPropagation()
              void runCodexAccountAction(
                `reauth:${account.id}`,
                () =>
                  accountOwner.kind === 'environment'
                    ? signInCodexAccountOnHost(accountOwner, account.id)
                    : window.api.codexAccounts.reauthenticate({
                        accountId: account.id
                      }),
                getProviderAccountRuntime(account)
              )
            }}
            disabled={isBusy}
            pending={isReauthing}
          />
          <AccountRowActionButton
            icon={<Trash2 className="size-3.5" />}
            label={t('auto.components.settings.AccountsPane.db209ee572', 'Remove')}
            onClick={(event) => {
              event.stopPropagation()
              setRemoveCodexTarget({
                id: account.id,
                runtime: getProviderAccountRuntime(account)
              })
            }}
            disabled={isBusy}
            pending={isRemoving}
            destructive
          />
        </>
      }
    />
  )
}
