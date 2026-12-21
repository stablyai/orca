import { LogIn } from 'lucide-react'
import { LoadingSpinner } from '../../../ui/LoadingSpinner'
import type { ClaudeRateLimitAccountsState } from '../../../../../../shared/agent-accounts/managed-account-types'
import { getManagedAccountPrimaryLabel } from '../../../../../../shared/agent-accounts/managed-account-display-names'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { selectClaudeProviderAccount } from '@/runtime/provider-accounts/observations/runtime-provider-account-selection'
import { signInClaudeAccountOnHost } from '@/runtime/provider-accounts/sign-in/runtime-host-account-sign-in-client'
import { Button } from '../../../ui/button'
import { ButtonGroup } from '../../../ui/button-group'
import {
  getProviderAccountRuntime,
  providerAccountIsActiveInView
} from '../../../provider-accounts/provider-account-visibility'
import {
  formatAccountTimestamp,
  getClaudeAccountRuntimeLabel,
  joinAccountDetails
} from '../scope/accounts-pane-runtime'
import { renameTargetFor, type AccountsPaneSectionModel } from '../accounts-pane-types'
import {
  canOfferClaudeSignInLink,
  ClaudeSignInLinkMenu,
  withCopiedClaudeLink
} from './claude-sign-in-link-menu'
import { AccountNameInlineEdit } from '../account-name-inline-edit'
import { ClaudeConfigFolderLine } from './claude-config-folder-line'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { AccountRowMoreMenu } from '../account-row-more-menu'
import { AccountCard, AccountCardTag } from '../account-card'
import { AccountCardUsage, AccountUsageDetails, canOfferAccountReset } from '../account-card-usage'
import { getObservedAccountUsage } from '../../../../../../shared/agent-usage/rate-limits/account-usage-observations'
import { getObservedAccountPlan } from '@/lib/provider-accounts/observed-account-plans'
import {
  formatClaudeMismatchedLogin,
  getClaudeAccountOrganizationLabel
} from '@/lib/provider-accounts/claude-account-label'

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
  const accountLabel = getManagedAccountPrimaryLabel(account)
  const clearRenameTarget = (): void =>
    setRenameTarget((current) =>
      current?.provider === 'claude' && current.id === account.id ? null : current
    )
  const reading = account.needsSignIn
    ? null
    : getObservedAccountUsage(claudeAccountUsage, { accountId: account.id, ...accountRuntimeView })
  const plan = getObservedAccountPlan(claudeAccountUsage, account.id, accountRuntimeView)
  const claudeReset = usageActions?.claudeReset
  const resetMatchesThisRow =
    claudeReset?.redeemingAccountId === undefined
      ? isActive && accountRuntimeView.runtime !== 'wsl'
      : claudeReset.redeemingAccountId === account.id
  const isResetRedeemingHere = Boolean(claudeReset?.isRedeeming && resetMatchesThisRow)
  const isResetFailedHere = Boolean(claudeReset?.failed && resetMatchesThisRow)
  const canOfferResetHere = Boolean(
    claudeReset &&
    !claudeReset.isRedeeming &&
    canOfferAccountReset({
      reading,
      isActive,
      isWsl: accountRuntimeView.runtime === 'wsl',
      canRedeemReset: claudeReset.canRedeem
    })
  )
  const resetAction =
    claudeReset && (canOfferResetHere || isResetRedeemingHere || isResetFailedHere)
      ? {
          canRedeem: canOfferResetHere,
          creditCount: claudeReset.creditCount,
          isRedeeming: isResetRedeemingHere,
          failed: isResetFailedHere,
          tooltip: claudeReset.tooltip,
          onReset: () => claudeReset.onReset(account.id)
        }
      : null
  // A named row keeps its sign-in email visible, most of all when it needs signing in.
  const namedEmail = account.displayName ? account.email : null
  const organization = getClaudeAccountOrganizationLabel(account, t)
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

  const mismatchedLoginLabel = account.mismatchedLogin
    ? formatClaudeMismatchedLogin(account.mismatchedLogin, t)
    : null
  const subtitle = joinAccountDetails(
    mismatchedLoginLabel
      ? [
          namedEmail,
          organization,
          t(
            'accounts.claude.signedInAsOther',
            'Signed in as {{value0}} instead. Sign in again to use this account',
            { value0: mismatchedLoginLabel }
          )
        ]
      : account.needsSignIn
        ? [
            namedEmail,
            organization,
            t('accounts.claude.signInRequired', 'Sign in again to use this account')
          ]
        : [namedEmail, organization, plan]
  )
  const runtimeLabel = getClaudeAccountRuntimeLabel(account, accountRuntime.label)
  const identity = joinAccountDetails([
    'Claude',
    accountLabel,
    account.displayName ? account.email : null,
    organization,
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

  const signInAgainLabel = t('accounts.claude.signInAgain', 'Sign in again')
  const offersSignInLink = canOfferClaudeSignInLink(accountRuntimeView.runtime)
  const needsSignIn = account.needsSignIn === true
  const signInAgainButton = (
    <Button
      type="button"
      size="toolbar"
      variant="outline"
      aria-label={`${signInAgainLabel} · ${identity}`}
      disabled={isBusy}
      onClick={(event) => {
        event.stopPropagation()
        void reauthenticate(false)
      }}
    >
      {isReauthing ? <LoadingSpinner className="size-3.5" /> : <LogIn />}
      {signInAgainLabel}
    </Button>
  )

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
          accountLabel
        )
      }
      orderHandle={orderHandle}
      stackActions={needsSignIn}
      label={identity}
      selecting={claudeAction === `select:${account.id}`}
      tags={
        accountRuntimeView.runtime === 'wsl' ? (
          <AccountCardTag tone="runtime">{runtimeLabel}</AccountCardTag>
        ) : undefined
      }
      active={isActive}
      paused={isPaused}
      editing={isEditing}
      renaming={isRenaming}
      detail={subtitle}
      folder={
        // A login-less account runs on System default, so its own folder would not be used.
        account.configDir &&
        !account.runsOnSystemDefault &&
        !isRemoteAccountScope &&
        !isWebClientLocation() &&
        accountRuntimeView.runtime === 'host' ? (
          <ClaudeConfigFolderLine
            dir={account.configDir}
            chosen={account.configDirChosen === true}
            problem={account.configDirProblem}
            systemDefault={false}
            identity={identity}
            disabled={isBusy}
            t={t}
            onChange={() =>
              void runClaudeAccountAction(
                `configDir:${account.id}`,
                async () =>
                  (await window.api.claudeAccounts.pickConfigDir({ accountId: account.id })) ??
                  claudeAccounts,
                accountRuntimeView
              )
            }
            onReset={() =>
              void runClaudeAccountAction(
                `configDir:${account.id}`,
                () => window.api.claudeAccounts.setConfigDir({ accountId: account.id, dir: null }),
                accountRuntimeView
              )
            }
          />
        ) : undefined
      }
      info={
        <>
          {lastSignedInTitle && <div className="text-muted-foreground">{lastSignedInTitle}</div>}
          {mismatchedLoginLabel ? (
            <div>
              {t(
                'accounts.claude.signedInAsOtherInfo',
                'Needs attention · Signed in as {{value0}} instead',
                { value0: mismatchedLoginLabel }
              )}
            </div>
          ) : needsSignIn ? (
            <div>{t('auto.components.settings.AccountsPane.93c47b333a', 'Needs sign-in')}</div>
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
        <>
          {needsSignIn ? (
            offersSignInLink ? (
              <ButtonGroup>
                {signInAgainButton}
                <ClaudeSignInLinkMenu
                  variant="outline"
                  className="size-7"
                  disabled={isRemoteAccountScope || isBusy}
                  onCopyLink={() => void reauthenticate(true)}
                />
              </ButtonGroup>
            ) : (
              signInAgainButton
            )
          ) : null}
          <AccountRowMoreMenu
            reapply={
              isActive && selectAccount
                ? { disabled: isBusy || isEditing, onSelect: selectAccount }
                : undefined
            }
            accountLabel={
              account.displayName || accountRuntimeView.runtime === 'wsl' || organization
                ? identity
                : accountLabel
            }
            t={t}
            rename={{
              disabled: isRemoving,
              pending: isRenaming,
              onRename: () =>
                setRenameTarget(renameTargetFor('claude', account, accountRuntimeView))
            }}
            signInAgain={
              needsSignIn
                ? undefined
                : {
                    label: signInAgainLabel,
                    disabled: isBusy,
                    pending: isReauthing,
                    onSignInAgain: () => void reauthenticate(false)
                  }
            }
            copySignInLink={
              !needsSignIn && offersSignInLink
                ? {
                    disabled: isRemoteAccountScope || isBusy,
                    onCopyLink: () => void reauthenticate(true)
                  }
                : undefined
            }
            pause={
              pauseControl
                ? {
                    paused: isPaused,
                    disabled: isRemoving,
                    onToggle: () => pauseControl.toggle('claude', account.id)
                  }
                : undefined
            }
            remove={{
              label: t('accounts.rowMenu.remove', 'Remove…'),
              disabled: isBusy,
              onRemove: () =>
                setRemoveClaudeTarget({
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
