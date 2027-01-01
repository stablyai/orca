import React from 'react'
import {
  CodexResetActionButton,
  CodexResetCredits,
  CodexResetConfirmation
} from './CodexResetCredits'
import { DropdownMenuItem, DropdownMenuLabel } from '@/components/ui/dropdown-menu'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import {
  AccountRuntimeToggle,
  CodexRestartStatusPrompt
} from '../composition/StatusBarAccountControls'
import { AccountUsageReading, AccountUsageUnavailable } from './AccountUsageGauge'
import { InlineUsageSignInAction, isUnavailableInactiveUsage } from '../usage/InlineProviderUsage'
import { hasUsageData } from '#shared/agent-usage/display/usage-provider-windows'
import { ProviderDetailsMenu } from '../usage/ProviderDetailsMenu'
import { canOfferReset } from '../usage/usage-row-actions'
import { useResetExpiryClock } from '../usage/useResetCountdownClock'
import { usageResetTimes } from '#shared/agent-usage/rate-limits/without-reset-windows'
import { formatDetailWithPlan } from '@/lib/provider-accounts/usage-roster-formatting'
import { hasAccountLimits, LiveAccountUsage, UnlistedAccountUsage } from './AccountUsageList'
import { AccountSignedOutNote } from './claude-account-card-sign-in'
import { AccountSwitchRowItem } from './AccountSwitchRowItem'
import { AccountSwitchSection } from './AccountSwitchList'
import { useCodexSwitcherController } from './use-codex-switcher-controller'
import type { OwnerUsageRateLimits } from '../usage/use-owner-usage-rate-limits'
import { isCodexUsageSignInRequired } from '#shared/agent-accounts/codex/codex-auth-errors'
import { hostSystemDefaultUsageId } from '#shared/agent-accounts/host-system-default-usage'
import {
  findLiveUsage,
  getCodexStatusRuntimeKey,
  type CodexStatusSwitchTarget
} from './status-bar-runtime-targets'
import { scopeCodexAuthFailure } from './status-bar-codex-accounts'
import type { AccountOwner } from '@/runtime/provider-accounts/ownership/wsl-host-account-owner'
import { getAccountOwnerKey } from './owner-account-rows'

type CodexSwitcherProps = {
  codex: ProviderRateLimits
  ownerUsage: OwnerUsageRateLimits
  asSubmenu?: boolean
  triggerContent?: React.ReactNode
  renderTriggerContent?: (rowAction: React.ReactNode) => React.ReactNode
}

function formatCodexSwitcherRowDetail(
  target: CodexStatusSwitchTarget,
  limits: ProviderRateLimits | null | undefined,
  providerAccountHostLabel: string | undefined,
  t: Translate
): string | null {
  const planDetail = formatDetailWithPlan(target.detail, limits)
  if (!target.alsoSystemDefault) {
    return planDetail ?? null
  }
  const cliLoginNote = providerAccountHostLabel
    ? t('accounts.cliLogin.alsoOnHost', 'Also the login on {{host}}', {
        host: providerAccountHostLabel
      })
    : t('accounts.cliLogin.alsoThisComputer', "Also this computer's login")
  return [planDetail, cliLoginNote].filter(Boolean).join(' · ')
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
  } = useCodexSwitcherController(codex, ownerUsage, owner)

  const isBusy = isSwitching || reauthenticatingAccountId !== null
  const signInRequired = codex.status === 'error' && isCodexUsageSignInRequired(codex)
  const authFailureAccount = codex.usageMetadata?.authFailureAccount
  const authFailureMatchesActive =
    authFailureAccount !== undefined &&
    activeTarget !== undefined &&
    (authFailureAccount.accountId === activeTarget.id ||
      (activeTarget.systemDefaultActive === true && authFailureAccount.accountId === null)) &&
    getCodexStatusRuntimeKey(authFailureAccount) ===
      getCodexStatusRuntimeKey(activeTarget.runtimeTarget)
  const displayedCodex = scopeCodexAuthFailure(
    codex,
    authFailureMatchesActive ? authFailureAccount.accountId : null
  )
  const activeSignInRequired = signInRequired && displayedCodex === codex
  const canSignInLocally = !hasActiveRuntimeEnvironment && authFailureMatchesActive
  const live = findLiveUsage(rosterKnown ? selectedGroup?.targets : undefined, displayedCodex)
  const cached = new Map(
    (open ? inactiveCodexAccounts : []).map((entry) => [entry.accountId, entry])
  )
  const rows = (open ? (selectedGroup?.targets ?? []) : []).map((target) => {
    const usageId = target.id ?? hostSystemDefaultUsageId('codex', target.runtimeTarget)
    const inactiveUsage = usageId ? cached.get(usageId) : null
    const limits = target === live.target ? live.limits : inactiveUsage?.rateLimits
    // Why: sign-in spawns a local `codex login`, so a remote-owned account can't be re-authed from this desktop.
    const showSignInAction =
      !hasActiveRuntimeEnvironment &&
      target.id !== null &&
      !target.systemDefaultActive &&
      (target.active
        ? activeSignInRequired && canSignInLocally
        : isUnavailableInactiveUsage(limits) ||
          (limits?.status === 'error' && isCodexUsageSignInRequired(limits)))
    return { target, inactiveUsage, limits, showSignInAction, usageId }
  })
  const now = useResetExpiryClock(usageResetTimes(live.limits))
  const showResetButton = isRedeemingReset || canOfferReset(live.limits, { canRedeemReset, now })
  const resetCredits =
    !signInRequired && resetCreditCount !== null && resetCreditCount > 0 ? (
      <CodexResetCredits
        unsupportedRuntime={
          owner.wslHostDistro !== null || selectedGroup?.runtimeTarget.runtime === 'wsl'
            ? 'wsl'
            : undefined
        }
        resetCreditCount={resetCreditCount}
        resetCreditExpiry={resetCreditExpiry}
        canRedeemReset={showResetButton}
        isRedeemingReset={isRedeemingReset}
        resetFailed={resetFailed}
        disabled={resetBlocked}
        onReset={handleResetMenuSelect}
        renderAction={(action) => (
          <DropdownMenuItem
            asChild
            disabled={isRedeemingReset}
            onSelect={(event) => event.preventDefault()}
          >
            {action}
          </DropdownMenuItem>
        )}
      />
    ) : undefined
  const usageSignInHint = activeSignInRequired
    ? canSignInLocally
      ? t('accounts.codex.usageSignInMessage', 'Sign in to see usage.')
      : t('accounts.codex.usageSignInSettingsMessage', 'Open Settings → Accounts to sign in.')
    : undefined
  // The active row stays in place; only inactive rows move under "Usage unavailable".
  const isUnavailableUsageRow = (row: (typeof rows)[number]): boolean =>
    row.showSignInAction && !row.target.active
  const unavailableUsageRows = rows.filter(isUnavailableUsageRow)
  const renderRow = ({
    target,
    inactiveUsage,
    limits,
    showSignInAction,
    usageId
  }: (typeof rows)[number]): React.JSX.Element => (
    <AccountSwitchRowItem
      label={target.name}
      detail={formatCodexSwitcherRowDetail(target, limits, providerAccountHostLabel, t)}
      active={target.active}
      paused={
        owner.wslHostDistro === null &&
        target.runtimeTarget.runtime === 'host' &&
        target.id !== null &&
        ownerUsage.pausedAccounts?.codex?.has(target.id)
      }
      key={`${selectedGroup?.key}:${target.id ?? 'system'}`}
      onSelect={(event) => {
        // Why: keep the menu open so the follow-up "restart live Codex tabs" prompt stays in this interaction.
        event.preventDefault()
        if (!target.active) {
          void handleSelectAccount(target.id, target.runtimeTarget)
        }
      }}
      disabled={isBusy}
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
      footer={target === live.target ? resetCredits : undefined}
    >
      {showSignInAction ? (
        target.active ? (
          <AccountSignedOutNote />
        ) : null
      ) : (
        renderUsage(target, inactiveUsage, usageId)
      )}
    </AccountSwitchRowItem>
  )
  function renderUsage(
    target: (typeof rows)[number]['target'],
    inactiveUsage: (typeof rows)[number]['inactiveUsage'],
    usageId: string | null
  ): React.ReactNode {
    if (target === live.target) {
      return (
        <LiveAccountUsage
          limits={live.limits}
          usageSignInHint={target.active ? usageSignInHint : undefined}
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
      return <LiveAccountUsage limits={limits} fetching={inactiveUsage.isFetching} />
    }
    // Why: a remote host may predate per-account readings, and an unread id is never read.
    return hasActiveRuntimeEnvironment || !usageId || target.active ? null : (
      <AccountUsageUnavailable />
    )
  }

  const showRowReset = resetCreditCount !== null && showResetButton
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
    ? selectedGroup?.targets.find(
        (target) =>
          target.id === confirmedResetAccountId ||
          (confirmedResetAccountId === null && target.alsoSystemDefault === true)
      )?.label
    : rosterKnown
      ? activeTarget?.label
      : undefined

  return (
    <ProviderDetailsMenu
      provider={displayedCodex}
      variant="limits"
      hasSavedLimits={
        rosterKnown && rows.some((row) => !row.showSignInAction && hasAccountLimits(row.limits))
      }
      asSubmenu={asSubmenu}
      triggerContent={renderTriggerContent ? renderTriggerContent(rowResetAction) : triggerContent}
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
      {open && !signInRequired && displayedCodex.status !== 'fetching' ? (
        <CodexRestartStatusPrompt />
      ) : null}
      <AccountSwitchSection
        readings={[
          live.target ? null : live.limits,
          ...rows.map((row) => (rosterKnown && !row.showSignInAction ? row.limits : null))
        ]}
        unlisted={
          live.target ? null : <UnlistedAccountUsage limits={live.limits} footer={resetCredits} />
        }
        rosterKnown={rosterKnown}
        onlyActiveAccount={rows.length === 1 && rows[0].target.active && !rows[0].showSignInAction}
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
    </ProviderDetailsMenu>
  )
}
