import { codexPickerReading, codexPickerNeedsSignIn } from './codex-picker-reading'
import { AccountPickerGroup, type PickerView } from './AccountPickerGroup'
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
import {
  AccountUsageGauge,
  AccountUsageReading,
  AccountUsageUnavailable
} from './AccountUsageGauge'
import { InlineUsageSignInAction, isUnavailableInactiveUsage } from '../usage/InlineProviderUsage'
import { hasUsageData } from '../../../../../shared/agent-usage/display/usage-provider-windows'
import { ProviderDetailsMenu } from '../usage/ProviderDetailsMenu'
import { canOfferReset } from '../usage/usage-row-actions'
import { AccountSwitchSection } from './AccountSwitchList'
import { AccountSwitchRowItem } from './AccountSwitchRowItem'
import { useCodexSwitcherController } from './use-codex-switcher-controller'
import type { OwnerUsageRateLimits } from '../usage/use-owner-usage-rate-limits'
import { isCodexUsageSignInRequired } from '../../../../../shared/agent-accounts/codex/codex-auth-errors'
import { hostSystemDefaultUsageId } from '../../../../../shared/agent-accounts/host-system-default-usage'
import { getCodexStatusRuntimeKey } from './status-bar-runtime-targets'
import { scopeCodexAuthFailure } from './status-bar-codex-accounts'
import type { AccountOwner } from '@/runtime/provider-accounts/ownership/wsl-host-account-owner'
import { getAccountOwnerKey } from './owner-account-rows'

type CodexSwitcherProps = {
  codex: ProviderRateLimits
  ownerUsage: OwnerUsageRateLimits
  picker?: PickerView
  asSubmenu?: boolean
  triggerContent?: React.ReactNode
  renderTriggerContent?: (rowAction: React.ReactNode) => React.ReactNode
}

export function CodexSwitcherMenu(props: CodexSwitcherProps): React.JSX.Element {
  const t = useTranslate()
  const owner = props.ownerUsage.owner
  if (!owner) {
    return (
      <ProviderDetailsMenu
        provider={props.codex}
        asSubmenu={props.asSubmenu}
        triggerContent={props.triggerContent}
        ariaLabel={t(
          'auto.components.status.bar.StatusBar.ba55303942',
          'Open Codex details and account switcher'
        )}
      />
    )
  }
  return <CodexSwitcherForOwner {...props} owner={owner} key={getAccountOwnerKey(owner)} />
}

function CodexSwitcherForOwner({
  codex,
  ownerUsage,
  picker,
  asSubmenu = false,
  triggerContent,
  renderTriggerContent,
  owner
}: CodexSwitcherProps & { owner: AccountOwner }): React.JSX.Element {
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
  } = useCodexSwitcherController(codex, ownerUsage, owner, asSubmenu)

  const isBusy = isSwitching || reauthenticatingAccountId !== null
  const signInRequired = codex.status === 'error' && isCodexUsageSignInRequired(codex)
  const authFailureAccount = codex.usageMetadata?.authFailureAccount
  const authFailureMatchesActive =
    authFailureAccount !== undefined &&
    activeTarget !== undefined &&
    authFailureAccount.accountId === activeTarget.id &&
    getCodexStatusRuntimeKey(authFailureAccount) ===
      getCodexStatusRuntimeKey(activeTarget.runtimeTarget)
  const displayedCodex = scopeCodexAuthFailure(
    codex,
    authFailureMatchesActive ? authFailureAccount.accountId : null
  )
  const activeSignInRequired = signInRequired && displayedCodex === codex
  const canSignInLocally = !hasActiveRuntimeEnvironment && authFailureMatchesActive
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
    return { target, inactiveUsage, showSignInAction, usageId }
  })
  // The active row stays in place; only inactive rows move under "Usage unavailable".
  const isUnavailableUsageRow = (row: (typeof rows)[number]): boolean =>
    row.showSignInAction && !row.target.active
  const unavailableUsageRows = rows.filter(isUnavailableUsageRow)
  const renderRow = ({
    target,
    inactiveUsage,
    showSignInAction,
    usageId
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
      {showSignInAction ? null : renderUsage(target.active, inactiveUsage, usageId)}
    </AccountSwitchRowItem>
  )
  function renderUsage(
    active: boolean,
    inactiveUsage: (typeof rows)[number]['inactiveUsage'],
    usageId: string | null
  ): React.ReactNode {
    if (active) {
      return (
        <AccountUsageGauge
          limits={displayedCodex}
          isFetching={displayedCodex.status === 'fetching'}
          detailed
        />
      )
    }
    const limits = inactiveUsage?.rateLimits
    // A login with no usage to read (API key, Bedrock) is a finished read without a reading.
    const hasReading = limits && (limits.status !== 'unavailable' || hasUsageData(limits))
    if (inactiveUsage?.isFetching && !hasReading) {
      return <AccountUsageReading />
    }
    if (hasReading) {
      return <AccountUsageGauge limits={limits} isFetching={inactiveUsage.isFetching} detailed />
    }
    // Why: a remote host may predate per-account readings, and an unread id is never read.
    return hasActiveRuntimeEnvironment || !usageId ? null : <AccountUsageUnavailable />
  }

  const showRowReset =
    resetCreditCount !== null &&
    (isRedeemingReset || canOfferReset(displayedCodex, { canRedeemReset }))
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

  const dialog = (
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
  )
  const panelFooter =
    !signInRequired && resetCreditCount !== null && resetCreditCount > 0 ? (
      <CodexResetCredits
        unsupportedRuntime={
          owner.wslHostDistro !== null || selectedGroup?.runtimeTarget.runtime === 'wsl'
            ? 'wsl'
            : undefined
        }
        resetCreditCount={resetCreditCount}
        resetCreditExpiry={resetCreditExpiry}
        canRedeemReset={isRedeemingReset || canOfferReset(displayedCodex, { canRedeemReset })}
        isRedeemingReset={isRedeemingReset}
        resetFailed={resetFailed}
        disabled={resetBlocked}
        onReset={handleResetMenuSelect}
        renderAction={
          picker
            ? undefined
            : (action) => (
                <DropdownMenuItem
                  asChild
                  disabled={isRedeemingReset}
                  onSelect={(event) => {
                    event.preventDefault()
                  }}
                >
                  {action}
                </DropdownMenuItem>
              )
        }
      />
    ) : undefined
  const topContent =
    !hasActiveRuntimeEnvironment && owner.wslHostDistro === null ? (
      <AccountRuntimeToggle
        groups={switchGroups}
        value={selectedRuntimeKey}
        onChange={(group) => void handleSelectRuntime(group)}
        ariaLabel={t('auto.components.status.bar.StatusBar.38b5647724', 'Codex usage runtime')}
      />
    ) : undefined
  if (picker) {
    const reading = activeTarget && codexPickerReading(activeTarget, displayedCodex, undefined)
    return (
      <AccountPickerGroup
        picker={picker}
        provider={displayedCodex}
        onOpenChange={handleOpenChange}
        busy={isBusy || isRedeemingReset}
        runtime={topContent}
        reset={reading && panelFooter}
        dialog={dialog}
        notice={
          open && !codexPickerNeedsSignIn(displayedCodex) ? (
            <CodexRestartStatusPrompt inline waiting={!reading || reading.status === 'fetching'} />
          ) : null
        }
        rows={
          rosterKnown
            ? rows.map(({ target, inactiveUsage, usageId }) => {
                const id = target.id
                const limits = codexPickerReading(target, displayedCodex, inactiveUsage?.rateLimits)
                const signIn = codexPickerNeedsSignIn(limits)
                const repairLocally =
                  !hasActiveRuntimeEnvironment &&
                  id !== null &&
                  (!target.active || authFailureMatchesActive)
                return {
                  id,
                  label: target.name,
                  detail:
                    target.detail ??
                    (id === null ? t('accounts.picker.cliLogin', 'CLI sign-in') : undefined),
                  active: target.active,
                  limits,
                  fetching: target.active
                    ? displayedCodex.status === 'fetching'
                    : inactiveUsage?.isFetching,
                  fallback:
                    !limits && usageId && !hasActiveRuntimeEnvironment ? (
                      <AccountUsageUnavailable />
                    ) : null,
                  select:
                    target.active || signIn
                      ? undefined
                      : () => handleSelectAccount(id, target.runtimeTarget),
                  signIn: !signIn
                    ? undefined
                    : repairLocally
                      ? () => void handleSignInAccount(id, target.runtimeTarget)
                      : () => picker.controller.handleOpenProviderAccounts('codex'),
                  signingIn: id !== null && reauthenticatingAccountId === id
                }
              })
            : []
        }
      />
    )
  }
  return (
    <ProviderDetailsMenu
      provider={displayedCodex}
      asSubmenu={asSubmenu}
      triggerContent={renderTriggerContent ? renderTriggerContent(rowResetAction) : triggerContent}
      dialog={dialog}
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
      panelFooter={panelFooter}
      topContent={topContent}
      open={open}
      onOpenChange={handleOpenChange}
    >
      {/* Why: restarting sessions onto a login that needs signing in again would break them. */}
      {open && !signInRequired && displayedCodex.status !== 'fetching' ? (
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
