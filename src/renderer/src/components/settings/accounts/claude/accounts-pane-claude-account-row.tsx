import { Loader2, RefreshCw, Trash2 } from 'lucide-react'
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
import type { AccountsPaneSectionModel } from '../accounts-pane-types'
import {
  canOfferClaudeSignInLink,
  ClaudeSignInLinkMenu,
  withCopiedClaudeLink
} from './claude-sign-in-link-menu'
import { AccountRenameButton, renameTargetFor } from '../account-rename-button'
import { AccountCard, AccountCardTag } from '../account-card'
import { getObservedAccountPlan } from '@/lib/provider-accounts/observed-account-plans'
import { getClaudeAccountOrganizationLabel } from '@/lib/provider-accounts/claude-account-label'

export function renderClaudeAccountRow(
  account: ClaudeRateLimitAccountsState['accounts'][number],
  model: AccountsPaneSectionModel,
  t: Translate = translate,
  intlLocale?: string
): React.JSX.Element {
  const {
    accountOwner,
    accountRuntime,
    accountRuntimeUnavailable,
    accountVisibilityOptions,
    claudeAccountPlans,
    claudeAccounts,
    claudeAction,
    isRemoteAccountScope,
    renamingAccountKeys,
    runClaudeAccountAction,
    setRemoveClaudeTarget,
    setRenameTarget
  } = model
  const isActive = providerAccountIsActiveInView(
    account,
    claudeAccounts,
    accountRuntime,
    accountVisibilityOptions
  )
  const isReauthing = claudeAction === `reauth:${account.id}`
  const isBusy = claudeAction !== 'idle' || accountRuntimeUnavailable
  const accountRuntimeView = getProviderAccountRuntime(account)
  const accountLabel = getManagedAccountPrimaryLabel(account)
  const plan = getObservedAccountPlan(claudeAccountPlans, account.id, accountRuntimeView)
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

  return (
    <AccountCard
      key={account.id}
      title={accountLabel}
      tags={
        <AccountCardTag tone="runtime">
          {getClaudeAccountRuntimeLabel(account, accountRuntime.label)}
        </AccountCardTag>
      }
      active={isActive}
      detail={
        <span className="truncate">
          {joinAccountDetails(
            account.needsSignIn
              ? [
                  namedEmail,
                  organization,
                  t('accounts.claude.signInRequired', 'Sign in again to use this account')
                ]
              : [
                  organization,
                  plan,
                  namedEmail,
                  formatAccountTimestamp(account.lastAuthenticatedAt, intlLocale)
                ]
          )}
        </span>
      }
      onSelect={() => {
        void runClaudeAccountAction(
          `select:${account.id}`,
          () =>
            selectClaudeProviderAccount(accountOwner, {
              accountId: account.id,
              ...accountRuntimeView
            }),
          accountRuntimeView
        )
      }}
      selectDisabled={isBusy || account.needsSignIn}
      actions={
        <>
          <AccountRenameButton
            t={t}
            disabled={claudeAction === `remove:${account.id}`}
            pending={renamingAccountKeys.has(`claude:${account.id}`)}
            onRename={() => setRenameTarget(renameTargetFor('claude', account, accountRuntimeView))}
          />
          <ButtonGroup>
            <Button
              variant="ghost-muted"
              size="xs"
              onClick={(event) => {
                event.stopPropagation()
                void reauthenticate(false)
              }}
              disabled={isBusy}
            >
              {isReauthing ? (
                <Loader2 className="size-3 animate-spin" />
              ) : (
                <RefreshCw className="size-3" />
              )}
              {t('accounts.claude.signInAgain', 'Sign in again')}
            </Button>
            {canOfferClaudeSignInLink(accountRuntimeView.runtime) ? (
              <ClaudeSignInLinkMenu
                variant="ghost"
                disabled={isRemoteAccountScope || isBusy}
                onCopyLink={() => void reauthenticate(true)}
              />
            ) : null}
          </ButtonGroup>
          <Button
            variant="ghost-muted-destructive"
            size="xs"
            onClick={(event) => {
              event.stopPropagation()
              setRemoveClaudeTarget({
                id: account.id,
                runtime: getProviderAccountRuntime(account)
              })
            }}
            disabled={isBusy}
          >
            <Trash2 className="size-3" />
            {t('auto.components.settings.AccountsPane.db209ee572', 'Remove')}
          </Button>
        </>
      }
    />
  )
}
