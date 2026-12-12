import { Loader2, LogIn } from 'lucide-react'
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
import { renameTargetFor, type AccountsPaneSectionModel } from '../accounts-pane-types'
import { getManagedAccountPrimaryLabel } from '../../../../../../shared/agent-accounts/managed-account-display-names'
import { Button } from '../../../ui/button'
import { AccountNameInlineEdit } from '../account-name-inline-edit'
import { AccountRowMoreMenu } from '../account-row-more-menu'
import { AccountCard, AccountCardTag } from '../account-card'
import { AccountCardUsage, canOfferAccountReset } from '../account-card-usage'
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
      tags={
        accountRuntimeView.runtime === 'wsl' && (
          <AccountCardTag tone="runtime">
            {getCodexAccountRuntimeLabel(account, accountRuntime.label)}
          </AccountCardTag>
        )
      }
      active={isActive}
      paused={isPaused}
      editing={isEditing}
      renaming={isRenaming}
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
          {rowNeedsSignIn ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={isBusy}
              onClick={(event) => {
                event.stopPropagation()
                void reauthenticate()
              }}
            >
              {isReauthing ? <Loader2 className="animate-spin" /> : <LogIn />}
              {signInAgainLabel}
            </Button>
          ) : null}
          <AccountRowMoreMenu
            accountLabel={accountLabel}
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
