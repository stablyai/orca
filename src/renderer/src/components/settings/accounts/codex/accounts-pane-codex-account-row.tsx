import { RefreshCw, Trash2 } from 'lucide-react'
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
import { AccountCard, AccountCardTag } from '../account-card'
import { AccountRowActionButton } from '../provider-account-list'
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
    runCodexAccountAction,
    setRemoveCodexTarget,
    setRenameTarget,
    accountOwner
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
  const accountDetail = getCodexAccountDisplayDetail(account, codexAccounts.accounts)
  const plan = getObservedCodexAccountPlan(
    codexAccountUsage,
    account,
    getProviderAccountRuntime(account)
  )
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
      footer={
        typeof account.autoUseExpiringReset === 'boolean' && (
          <label className="flex items-center justify-between gap-3">
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="text-xs font-medium">
                {t('accounts.codex.autoUseExpiringReset', 'Use expiring free resets automatically')}
              </span>
              <span className="text-2xs text-muted-foreground">
                {t(
                  'accounts.codex.autoUseExpiringResetDescription',
                  'Uses a free reset in its last 30 minutes while this account is active.'
                )}
              </span>
              {account.expiringResetStatus ? (
                <span className="text-2xs text-muted-foreground" role="status">
                  {expiringResetResultText(account.expiringResetStatus, t)}
                </span>
              ) : null}
            </span>
            <Switch
              checked={account.autoUseExpiringReset}
              disabled={isBusy}
              onCheckedChange={(enabled) => {
                void runCodexAccountAction(
                  `auto-reset:${account.id}`,
                  () =>
                    setCodexAutoUseExpiringReset(accountOwner, { accountId: account.id, enabled }),
                  getProviderAccountRuntime(account)
                )
              }}
            />
          </label>
        )
      }
      actions={
        <>
          {/* Keep maintenance actions lighter so account selection remains primary in dense lists. */}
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
