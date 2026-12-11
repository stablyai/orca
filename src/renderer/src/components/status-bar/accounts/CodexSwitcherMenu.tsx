import React from 'react'
import {
  CodexResetActionButton,
  CodexResetCredits,
  CodexResetConfirmation
} from './CodexResetCredits'
import { DropdownMenuItem, DropdownMenuLabel } from '@/components/ui/dropdown-menu'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { useTranslate } from '@/i18n/use-translate'
import {
  AccountRuntimeToggle,
  CodexRestartStatusPrompt
} from '../composition/StatusBarAccountControls'
import { AccountUsageGauge } from './AccountUsageGauge'
import {
  InlineUsageSignInAction,
  InlineUsageSkeleton,
  isUnavailableInactiveUsage
} from '../usage/InlineProviderUsage'
import { ProviderDetailsMenu } from '../usage/ProviderDetailsMenu'
import { canOfferReset } from '../usage/usage-row-actions'
import { AccountSwitchSection } from './AccountSwitchList'
import { AccountSwitchRowItem } from './AccountSwitchRowItem'
import { useCodexSwitcherController } from './use-codex-switcher-controller'
import {
  useAccountOwnerUsage,
  type OwnerUsageRateLimits
} from '../usage/use-owner-usage-rate-limits'
import { isCodexUsageSignInRequired } from '../../../../../shared/agent-accounts/codex/codex-auth-errors'
import { hostSystemDefaultUsageId } from '../../../../../shared/agent-accounts/host-system-default-usage'
import { getCodexStatusRuntimeKey } from './status-bar-runtime-targets'
import { scopeCodexAuthFailure } from './status-bar-codex-accounts'
import {
  accountOwnerFor,
  wslHostDistroForTarget,
  type AccountOwner
} from '@/runtime/provider-accounts/ownership/wsl-host-account-owner'
import { getAccountOwnerKey } from './owner-account-rows'
import { useAppStore } from '@/store/index'
import { providerChatAccountControl, type ChatAccountAction } from './ProviderAccountChatButton'

type CodexSwitcherProps = {
  codex: ProviderRateLimits | null
  iconOnly?: boolean
  asSubmenu?: boolean
  triggerContent?: React.ReactNode
  renderTriggerContent?: (rowAction: React.ReactNode) => React.ReactNode
} & (
  | { chatAction: ChatAccountAction; ownerUsage?: never }
  | { ownerUsage: OwnerUsageRateLimits; chatAction?: never }
)

export function CodexSwitcherMenu(props: CodexSwitcherProps): React.JSX.Element | null {
  const t = useTranslate()
  if (props.chatAction) {
    return <ChatCodexSwitcherMenu {...props} chatAction={props.chatAction} />
  }
  const owner = props.ownerUsage.owner
  if (!owner) {
    return (
      <ProviderDetailsMenu
        provider={props.codex}
        iconOnly={props.iconOnly}
        asSubmenu={props.asSubmenu}
        triggerContent={props.triggerContent}
        ariaLabel={t(
          'auto.components.status.bar.StatusBar.ba55303942',
          'Open Codex details and account switcher'
        )}
      />
    )
  }
  return (
    <CodexSwitcherForOwner
      {...props}
      owner={owner}
      ownerUsage={props.ownerUsage}
      key={getAccountOwnerKey(owner)}
    />
  )
}

function ChatCodexSwitcherMenu(
  props: CodexSwitcherProps & { chatAction: ChatAccountAction }
): React.JSX.Element | null {
  const target = props.chatAction.target
  const distro = useAppStore((s) => wslHostDistroForTarget(target, s.runtimeEnvironments))
  const owner = React.useMemo(() => accountOwnerFor(target, distro), [target, distro])
  const ownerUsage = useAccountOwnerUsage(
    owner,
    useAppStore((s) => s.rateLimits),
    null,
    { includeAntigravity: false }
  )
  return (
    <CodexSwitcherForOwner
      {...props}
      key={getAccountOwnerKey(owner)}
      owner={owner}
      ownerUsage={ownerUsage}
    />
  )
}

function CodexSwitcherForOwner({
  codex,
  ownerUsage,
  chatAction,
  iconOnly = false,
  asSubmenu = false,
  triggerContent,
  renderTriggerContent,
  owner
}: Omit<CodexSwitcherProps, 'chatAction' | 'ownerUsage'> & {
  chatAction?: ChatAccountAction
  owner: AccountOwner
  ownerUsage: OwnerUsageRateLimits
}): React.JSX.Element | null {
  const t = useTranslate()
  const {
    activeTarget,
    canRedeemReset,
    confirmedResetAccountId,
    handleConfirmReset,
    handleOpenChange,
    handleResetMenuSelect,
    handleSelectAccount,
    handleSelectRuntime,
    handleSignInAccount,
    hasActiveRuntimeEnvironment,
    inactiveCodexAccounts,
    isRedeemingReset,
    isSwitching,
    open,
    openSettingsPage,
    openSettingsTarget,
    providerAccountHostLabel,
    reauthenticatingAccountId,
    resetBlocked,
    resetConfirmOpen,
    resetFailed,
    rosterKnown,
    resetCreditCount,
    resetCreditExpiry,
    selectedGroup,
    selectedRuntimeKey,
    setResetConfirmOpen,
    setSkipFutureResetConfirm,
    skipFutureResetConfirm,
    switchGroups
  } = useCodexSwitcherController(codex, ownerUsage, owner, asSubmenu, chatAction)

  const isBusy = isSwitching || reauthenticatingAccountId !== null
  const signInRequired =
    codex !== null && codex.status === 'error' && isCodexUsageSignInRequired(codex)
  const authFailureAccount = codex?.usageMetadata?.authFailureAccount
  const authFailureMatchesActive =
    authFailureAccount !== undefined &&
    activeTarget !== undefined &&
    authFailureAccount.accountId === activeTarget.id &&
    getCodexStatusRuntimeKey(authFailureAccount) ===
      getCodexStatusRuntimeKey(activeTarget.runtimeTarget)
  const displayedCodex =
    codex === null
      ? null
      : scopeCodexAuthFailure(codex, authFailureMatchesActive ? authFailureAccount.accountId : null)
  const activeSignInRequired = signInRequired && displayedCodex === codex
  const canSignInLocally = !hasActiveRuntimeEnvironment && authFailureMatchesActive
  const accountControl = providerChatAccountControl(
    'codex',
    chatAction,
    rosterKnown,
    selectedGroup?.targets.filter((target) => target.id !== null).length ?? 0,
    isBusy
  )
  if (chatAction && ownerUsage.remoteUnreachable) {
    return null
  }
  if (accountControl?.add) {
    return owner.target.kind === 'local' ? accountControl.button : null
  }
  const rows = (selectedGroup?.targets ?? []).map((target) => {
    const usageId = target.id ?? hostSystemDefaultUsageId('codex', target.runtimeTarget)
    const inactiveUsage = usageId
      ? inactiveCodexAccounts.find((a) => a.accountId === usageId)
      : null
    const limits = inactiveUsage?.rateLimits
    // Why: sign-in spawns a local `codex login`, so a remote-owned account can't be re-authed from this desktop.
    const showSignInAction =
      !hasActiveRuntimeEnvironment &&
      target.id !== null &&
      (target.active
        ? activeSignInRequired && canSignInLocally
        : isUnavailableInactiveUsage(limits) ||
          (limits?.status === 'error' && isCodexUsageSignInRequired(limits)))
    return { target, inactiveUsage, showSignInAction }
  })
  // The active row stays in place; only inactive rows move under "Usage unavailable".
  const isUnavailableUsageRow = (row: (typeof rows)[number]): boolean =>
    row.showSignInAction && !row.target.active
  const unavailableUsageRows = rows.filter(isUnavailableUsageRow)
  const renderRow = ({
    target,
    inactiveUsage,
    showSignInAction
  }: (typeof rows)[number]): React.JSX.Element => (
    <AccountSwitchRowItem
      label={target.name}
      detail={target.detail}
      active={target.active}
      key={`${selectedGroup?.key}:${target.id ?? 'system'}`}
      onSelect={(event) => {
        // Why: keep the menu open so the follow-up "restart live Codex tabs" prompt stays in this interaction.
        event.preventDefault()
        if (!target.active) {
          void handleSelectAccount(target.id, target.runtimeTarget)
        }
      }}
      disabled={isBusy || target.active}
      action={
        showSignInAction ? (
          <InlineUsageSignInAction
            accountLabel={target.label}
            isSigningIn={reauthenticatingAccountId === target.id}
            disabled={isBusy}
            onSignIn={() => {
              if (target.id !== null) {
                void handleSignInAccount(target.id, target.runtimeTarget)
              }
            }}
          />
        ) : undefined
      }
    >
      {showSignInAction ? null : renderUsage(target.active, inactiveUsage)}
    </AccountSwitchRowItem>
  )
  function renderUsage(
    active: boolean,
    inactiveUsage: (typeof rows)[number]['inactiveUsage']
  ): React.ReactNode {
    if (active) {
      return displayedCodex ? (
        <AccountUsageGauge
          limits={displayedCodex}
          isFetching={displayedCodex.status === 'fetching'}
          detailed
        />
      ) : null
    }
    if (inactiveUsage?.isFetching && !inactiveUsage.rateLimits) {
      return <InlineUsageSkeleton />
    }
    return inactiveUsage?.rateLimits ? (
      <AccountUsageGauge
        limits={inactiveUsage.rateLimits}
        isFetching={inactiveUsage.isFetching}
        detailed
      />
    ) : null
  }

  const showRowReset =
    resetCreditCount !== null &&
    (isRedeemingReset ||
      (displayedCodex !== null && canOfferReset(displayedCodex, { canRedeemReset })))
  const rowResetAction = showRowReset ? (
    <CodexResetActionButton
      resetCreditCount={resetCreditCount}
      isRedeemingReset={isRedeemingReset}
      resetFailed={resetFailed}
      disabled={resetBlocked}
      onReset={handleResetMenuSelect}
      stopRowEvents
    />
  ) : null
  const confirmAccountLabel = providerAccountHostLabel
    ? selectedGroup?.targets.find((target) => target.id === confirmedResetAccountId)?.label
    : rosterKnown
      ? activeTarget?.label
      : undefined

  return (
    <ProviderDetailsMenu
      provider={displayedCodex}
      iconOnly={iconOnly}
      asSubmenu={asSubmenu}
      triggerContent={
        renderTriggerContent
          ? renderTriggerContent(rowResetAction)
          : (accountControl?.button ?? triggerContent)
      }
      dialog={
        <CodexResetConfirmation
          open={resetConfirmOpen}
          onOpenChange={setResetConfirmOpen}
          skipFutureResetConfirm={skipFutureResetConfirm}
          onSkipChange={setSkipFutureResetConfirm}
          isRedeemingReset={isRedeemingReset}
          onConfirm={handleConfirmReset}
          accountLabel={confirmAccountLabel}
          hostLabel={providerAccountHostLabel}
        />
      }
      ariaLabel={t(
        'auto.components.status.bar.StatusBar.ba55303942',
        'Open Codex details and account switcher'
      )}
      variant="account"
      usageSignInHint={
        activeSignInRequired
          ? canSignInLocally
            ? t('accounts.codex.usageSignInMessage', 'Sign in to see usage.')
            : t('accounts.codex.usageSignInSettingsMessage', 'Open Settings → Accounts to sign in.')
          : undefined
      }
      accountLabel={
        rosterKnown
          ? (activeTarget?.label ??
            t('auto.components.status.bar.StatusBar.c676918adc', 'System default'))
          : undefined
      }
      panelFooter={
        !signInRequired && resetCreditCount !== null && resetCreditCount > 0 ? (
          <CodexResetCredits
            unsupportedRuntime={
              owner.wslHostDistro !== null || selectedGroup?.runtimeTarget.runtime === 'wsl'
                ? 'wsl'
                : undefined
            }
            resetCreditCount={resetCreditCount}
            resetCreditExpiry={resetCreditExpiry}
            canRedeemReset={
              isRedeemingReset ||
              (displayedCodex !== null && canOfferReset(displayedCodex, { canRedeemReset }))
            }
            isRedeemingReset={isRedeemingReset}
            resetFailed={resetFailed}
            disabled={resetBlocked}
            onReset={handleResetMenuSelect}
            renderAction={(action) => (
              <DropdownMenuItem
                asChild
                disabled={isRedeemingReset}
                onSelect={(event) => {
                  event.preventDefault()
                }}
              >
                {action}
              </DropdownMenuItem>
            )}
          />
        ) : undefined
      }
      topContent={
        !hasActiveRuntimeEnvironment && owner.wslHostDistro === null ? (
          <AccountRuntimeToggle
            groups={switchGroups}
            value={selectedRuntimeKey}
            onChange={(group) => void handleSelectRuntime(group)}
            ariaLabel={t('auto.components.status.bar.StatusBar.38b5647724', 'Codex usage runtime')}
          />
        ) : undefined
      }
      open={open}
      onOpenChange={handleOpenChange}
    >
      {/* Why: restarting sessions onto a login that needs signing in again would break them. */}
      {!chatAction && open && !signInRequired && displayedCodex?.status !== 'fetching' ? (
        <CodexRestartStatusPrompt />
      ) : null}
      {/* Why: until the host lists its accounts, the empty roster's only row would claim "System default". */}
      {rosterKnown ? (
        <AccountSwitchSection
          heading={t('auto.components.status.bar.AccountSwitchList.accounts', 'Accounts')}
          targets={selectedGroup?.targets ?? []}
          panelShowsActiveAccount={!(activeSignInRequired && canSignInLocally)}
          onOpenSettings={() => {
            openSettingsTarget({
              pane: 'accounts',
              repoId: null,
              sectionId: 'accounts-codex',
              hostScope: owner.target
            })
            openSettingsPage()
          }}
        >
          {rows.filter((row) => !isUnavailableUsageRow(row)).map(renderRow)}
          {unavailableUsageRows.length > 0 ? (
            <>
              <DropdownMenuLabel className="mt-1">
                {t('auto.components.status.bar.tooltip.f8b8dbed85', 'Usage unavailable')}
              </DropdownMenuLabel>
              {unavailableUsageRows.map(renderRow)}
            </>
          ) : null}
        </AccountSwitchSection>
      ) : null}
    </ProviderDetailsMenu>
  )
}
