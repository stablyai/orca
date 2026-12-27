import React, { useMemo } from 'react'
import {
  CodexResetActionButton,
  CodexResetCredits,
  formatResetCreditsAvailableLabel,
  formatResetCreditsDetail,
  CodexResetConfirmation
} from './CodexResetCredits'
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
import { useResetExpiryClock } from '../usage/useResetCountdownClock'
import { usageResetTimes } from '../../../../../shared/agent-usage/rate-limits/without-reset-windows'
import { formatDetailWithPlan } from '@/lib/provider-accounts/usage-roster-formatting'
import { LiveAccountUsage, UnlistedAccountUsage } from './AccountUsageList'
import { AccountSignedOutNote } from './claude-account-card-sign-in'
import { AccountSwitchRowItem } from './AccountSwitchRowItem'
import { AccountListHeading, AccountSwitchSection } from './AccountSwitchList'
import { accountRowNotes } from './account-row-note'
import { useCodexSwitcherController } from './use-codex-switcher-controller'
import type { OwnerUsageRateLimits } from '../usage/use-owner-usage-rate-limits'
import { hostSystemDefaultUsageId } from '../../../../../shared/agent-accounts/host-system-default-usage'
import { findLiveUsage, getCodexStatusRuntimeKey } from './status-bar-runtime-targets'
import { codexAccountSignInState } from '../../settings/accounts/codex/codex-account-sign-in-state'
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

/** A login that is missing or was refused; any other failed read is not one. */
function needsSignIn(
  usage: ProviderRateLimits | null | undefined,
  lastAuthenticatedAt = 0
): boolean {
  return codexAccountSignInState({
    needsReauthentication: false,
    usage: usage ?? null,
    lastAuthenticatedAt
  }).needsSignIn
}

/** Names the saved account whose login is missing, as a refused login already is. */
function withSignedOutAccount(codex: ProviderRateLimits): ProviderRateLimits {
  const attempted = codex.usageMetadata?.attemptedAccount
  // Why saved only: System default without a login has no sign-in here and keeps its own message.
  return codex.status === 'unavailable' && attempted?.accountId && needsSignIn(codex)
    ? {
        ...codex,
        usageMetadata: {
          ...codex.usageMetadata,
          authFailureAccount: { ...attempted, accountId: attempted.accountId }
        }
      }
    : codex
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
  codex: reading,
  ownerUsage,
  asSubmenu = false,
  triggerContent,
  renderTriggerContent,
  owner
}: CodexSwitcherProps & { owner: AccountOwner }): React.JSX.Element {
  const t = useTranslate()
  const codex = useMemo(() => withSignedOutAccount(reading), [reading])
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
  const authFailureAccount = codex.usageMetadata?.authFailureAccount
  const authFailureMatchesActive =
    authFailureAccount !== undefined &&
    activeTarget !== undefined &&
    authFailureAccount.accountId === activeTarget.id &&
    getCodexStatusRuntimeKey(authFailureAccount) ===
      getCodexStatusRuntimeKey(activeTarget.runtimeTarget)
  const signInRequired =
    (codex.status === 'error' || authFailureAccount !== undefined) &&
    needsSignIn(codex, authFailureMatchesActive ? activeTarget.lastAuthenticatedAt : undefined)
  const displayedCodex = scopeCodexAuthFailure(
    codex,
    authFailureMatchesActive ? authFailureAccount.accountId : null
  )
  const activeSignInRequired = signInRequired && displayedCodex === codex
  const canSignInLocally = !hasActiveRuntimeEnvironment && authFailureMatchesActive
  const live = findLiveUsage(rosterKnown ? selectedGroup?.targets : undefined, displayedCodex)
  const rows = (selectedGroup?.targets ?? []).map((target) => {
    const usageId = target.id ?? hostSystemDefaultUsageId('codex', target.runtimeTarget)
    const inactiveUsage = usageId
      ? inactiveCodexAccounts.find((a) => a.accountId === usageId)
      : null
    const limits = target === live.target ? live.limits : inactiveUsage?.rateLimits
    // Why: sign-in spawns a local `codex login`, so a remote-owned account can't be re-authed from this desktop.
    const showSignInAction =
      !hasActiveRuntimeEnvironment &&
      target.id !== null &&
      (target.active
        ? activeSignInRequired && canSignInLocally
        : isUnavailableInactiveUsage(limits) || needsSignIn(limits, target.lastAuthenticatedAt))
    return { target, inactiveUsage, limits, showSignInAction, usageId }
  })
  const now = useResetExpiryClock(usageResetTimes(displayedCodex))
  const showResetButton = isRedeemingReset || canOfferReset(displayedCodex, { canRedeemReset, now })
  const resetUnsupported =
    owner.wslHostDistro !== null || selectedGroup?.runtimeTarget.runtime === 'wsl'
  const hasResetCredits = !signInRequired && resetCreditCount !== null && resetCreditCount > 0
  // Why on hover too: a reset that cannot be used here shows nowhere else.
  const resetDetail = hasResetCredits
    ? formatResetCreditsDetail(
        formatResetCreditsAvailableLabel(resetCreditCount, resetUnsupported ? 'wsl' : undefined, t),
        resetCreditExpiry
      )
    : null
  const resetCredits =
    hasResetCredits && !resetUnsupported && showResetButton ? (
      <CodexResetCredits
        resetCreditCount={resetCreditCount}
        resetCreditExpiry={resetCreditExpiry}
        canRedeemReset
        isRedeemingReset={isRedeemingReset}
        resetFailed={resetFailed}
        disabled={resetBlocked}
        onReset={handleResetMenuSelect}
        asMenuItem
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
  const noteFor = accountRowNotes(rows.map(({ target }) => target.email))
  const renderRow = ({
    target,
    inactiveUsage,
    limits,
    showSignInAction,
    usageId
  }: (typeof rows)[number]): React.JSX.Element => {
    const detail = formatDetailWithPlan(target.detail, limits)
    return (
      <AccountSwitchRowItem
        label={target.name}
        detail={
          [detail, target === live.target ? resetDetail : null].filter(Boolean).join('\n') || null
        }
        note={noteFor(target.email, detail, target.note)}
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
  }
  function renderUsage(
    target: (typeof rows)[number]['target'],
    inactiveUsage: (typeof rows)[number]['inactiveUsage'],
    usageId: string | null
  ): React.ReactNode {
    if (target === live.target) {
      // Signed in since this reading: the next one is on its way.
      if (needsSignIn(live.limits) && !needsSignIn(live.limits, target.lastAuthenticatedAt)) {
        return <AccountUsageReading />
      }
      return <LiveAccountUsage limits={live.limits} usageSignInHint={usageSignInHint} />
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
    ? selectedGroup?.targets.find((target) => target.id === confirmedResetAccountId)?.label
    : rosterKnown
      ? activeTarget?.label
      : undefined

  return (
    <ProviderDetailsMenu
      provider={displayedCodex}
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
      signedOut={activeSignInRequired}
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
        readings={[live.target ? null : live.limits, ...rows.map((row) => row.limits)]}
        unlisted={
          live.target ? null : (
            <UnlistedAccountUsage
              limits={live.limits}
              detail={resetDetail}
              footer={resetCredits}
              usageSignInHint={usageSignInHint}
            />
          )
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
            <AccountListHeading>
              {t('auto.components.status.bar.tooltip.f8b8dbed85', 'Usage unavailable')}
            </AccountListHeading>
            {unavailableUsageRows.map(renderRow)}
          </>
        ) : null}
      </AccountSwitchSection>
    </ProviderDetailsMenu>
  )
}
