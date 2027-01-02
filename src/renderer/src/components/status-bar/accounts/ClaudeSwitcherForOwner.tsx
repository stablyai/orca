import { runWithFinally } from '@/lib/run-with-finally'
import { useClaudeSwitcherState } from './use-claude-switcher-state'
import type { ClaudeSwitcherMenuProps } from './ClaudeSwitcherMenu'
import type { ChatAccountAction } from './ProviderAccountChatButton'
import type { OwnerUsageRateLimits } from '../usage/use-owner-usage-rate-limits'
import { useProviderAccountList } from './use-provider-account-list'
import { providerChatAccountControl } from './ProviderAccountChatButton'
import React, { useCallback, useState } from 'react'
import type { AccountOwner } from '@/runtime/provider-accounts/ownership/wsl-host-account-owner'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { emptyClaudeAccountsState } from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import {
  claudeRemoteWslDefaultUnavailableMessage,
  selectClaudeProviderAccount
} from '@/runtime/provider-accounts/observations/runtime-provider-account-selection'
import { isSameUsageSlot } from '#shared/agent-usage/rate-limits/account-usage-observations'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import {
  getWindowsTerminalCapabilityOwnerKey,
  useWindowsTerminalCapabilities
} from '@/runtime/hosts/capabilities/windows-terminal-capabilities'
import {
  claudeRowUsageId,
  findLiveUsage,
  getStatusBarPreferredWslDistro,
  shouldIncludeSettingsWslRuntime,
  toCodexStatusRuntimeTarget,
  type ClaudeStatusSwitchGroup,
  type CodexStatusRuntimeTarget
} from './status-bar-runtime-targets'
import {
  buildClaudeStatusSwitchGroups,
  getClaudeStatusRuntimeKey,
  signedInClaudeAccountCount,
  getClaudeStatusActiveId,
  normalizeClaudeStatusRuntimeTarget,
  resolveClaudeStatusAccountState
} from './status-bar-claude-accounts'
import { handleRunningClaudeSessionsAfterSwitchLazily } from '@/lib/provider-accounts/claude-account-switch-prompt'
import { AccountRuntimeToggle } from '../composition/StatusBarAccountControls'
import { InlineUsageSignInAction } from '../usage/InlineProviderUsage'
import { formatDetailWithPlan } from '@/lib/provider-accounts/usage-roster-formatting'
import { isClaudeAccountNotChecked, renderClaudeRowUsage } from './AccountUsageGauge'
import { hasAccountLimits, LiveAccountUsage, UnlistedAccountUsage } from './AccountUsageList'
import { shouldHideInlineAccountLabel } from './account-usage-list-presentation'
import { AccountSwitchSection, AccountSwitchSignedOutHeading } from './AccountSwitchList'
import { AccountSwitchRowItem } from './AccountSwitchRowItem'
import { ProviderDetailsMenu } from '../usage/ProviderDetailsMenu'
import { claudeInactiveUsageId } from '#shared/agent-accounts/claude/claude-system-default-usage'
import { claudeSwitcherScope } from './claude-switcher-scope'
import { getOwnerAccountRows } from './owner-account-rows'
import {
  claudeAccountCardSignIn,
  toastClaudeSwitchFailure,
  useClaudeAccountSignIn,
  useOpenClaudeAccountSettings
} from './claude-account-card-sign-in'
import { appStoreActions } from '@/store/actions'

const EMPTY_CLAUDE_ACCOUNTS = emptyClaudeAccountsState()

function isPausedClaudeAccount(
  owner: AccountOwner,
  pausedAccounts: OwnerUsageRateLimits['pausedAccounts'],
  target: { id: string | null; runtimeTarget: CodexStatusRuntimeTarget }
): boolean {
  return (
    owner.wslHostDistro === null &&
    target.runtimeTarget.runtime === 'host' &&
    target.id !== null &&
    Boolean(pausedAccounts?.claude?.has(target.id))
  )
}

function resolveClaudeLayout(params: {
  liveTargetPresent: boolean
  hasLive: boolean
  rosterKnown: boolean
  chatOnRemote: boolean
  activeSignIn: React.ReactNode
  rows: readonly {
    target: {
      id: string | null
      active: boolean
      needsSignIn?: boolean
      runtimeTarget: CodexStatusRuntimeTarget
    }
    signInId: string | null
  }[]
  owner: AccountOwner
  pausedAccounts: OwnerUsageRateLimits['pausedAccounts']
}): { onlyActiveAccount: boolean; hideInlineAccountLabel: boolean } {
  const {
    liveTargetPresent,
    hasLive,
    rosterKnown,
    chatOnRemote,
    activeSignIn,
    rows,
    owner,
    pausedAccounts
  } = params
  const onlyActiveAccount = rows.length === 1 && rows[0].target.active && !chatOnRemote
  if (!hasLive) {
    return { onlyActiveAccount, hideInlineAccountLabel: false }
  }
  const hideInlineAccountLabel = shouldHideInlineAccountLabel({
    rowCount: (liveTargetPresent ? 0 : 1) + (rosterKnown ? rows.length : 0),
    singleActiveRow: !liveTargetPresent || onlyActiveAccount,
    hasRowBadgeOrAction:
      onlyActiveAccount &&
      (Boolean(activeSignIn) ||
        rows[0].signInId !== null ||
        Boolean(rows[0].target.needsSignIn) ||
        isPausedClaudeAccount(owner, pausedAccounts, rows[0].target))
  })
  return { onlyActiveAccount, hideInlineAccountLabel }
}

export function ClaudeSwitcherForOwner({
  claude,
  iconOnly,
  asSubmenu = false,
  triggerContent,
  chatAction,
  ownerUsage,
  owner
}: Omit<ClaudeSwitcherMenuProps, 'chatAction' | 'ownerUsage'> & {
  chatAction?: ChatAccountAction
  /** Rows, roster and readings all come from this owner's observation. */
  ownerUsage: OwnerUsageRateLimits
  owner: AccountOwner
}): React.JSX.Element | null {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [isSwitching, setIsSwitching] = useState(false)
  const fetchSettings = appStoreActions.fetchSettings
  const recordFeatureInteraction = appStoreActions.recordFeatureInteraction
  const refreshClaudeRateLimitsForTarget = appStoreActions.refreshClaudeRateLimitsForTarget
  const fetchInactiveClaudeAccountUsage = appStoreActions.fetchInactiveClaudeAccountUsage
  const { runtimeTarget, wslHostDistro, chatOnHost } = claudeSwitcherScope(chatAction, owner)
  const openAccountSettings = useOpenClaudeAccountSettings(runtimeTarget, Boolean(chatAction))
  const activeRuntimeEnvironmentId = runtimeTargetEnvironmentId(runtimeTarget)
  const hasActiveRuntimeEnvironment = activeRuntimeEnvironmentId !== null
  const { settings, ownHostName, accountSettings, claudeAccountSyncKey } = useClaudeSwitcherState(
    chatAction,
    activeRuntimeEnvironmentId
  )
  const providerAccountHostLabel = hasActiveRuntimeEnvironment
    ? (ownHostName ?? t('auto.components.status.bar.StatusBar.remoteServerLabel', 'Remote server'))
    : undefined
  const windowsTerminalCapabilities = useWindowsTerminalCapabilities(
    navigator.userAgent.includes('Windows') || hasActiveRuntimeEnvironment,
    false,
    getWindowsTerminalCapabilityOwnerKey(activeRuntimeEnvironmentId),
    runtimeTarget
  )
  const { accounts, setAccounts, accountsLoaded, loadAccounts, mountedRef } =
    useProviderAccountList(
      'claude',
      runtimeTarget,
      claudeAccountSyncKey,
      EMPTY_CLAUDE_ACCOUNTS,
      !ownerUsage.remoteOwner || wslHostDistro !== null
    )
  const { signingInId, handleSignIn } = useClaudeAccountSignIn(loadAccounts, mountedRef)
  const {
    roster,
    rosterKnown,
    inactiveAccounts: inactiveClaudeAccounts,
    usageTarget
  } = getOwnerAccountRows('claude', ownerUsage, accounts, EMPTY_CLAUDE_ACCOUNTS)
  const claudeTarget = wslHostDistro
    ? { runtime: 'wsl' as const, wslDistro: wslHostDistro }
    : usageTarget
  // Why: a chat's local list loads on its own; a remote roster rides the owner's stream.
  const rosterLoaded = ownerUsage.remoteOwner && !wslHostDistro ? rosterKnown : accountsLoaded
  const accountState = resolveClaudeStatusAccountState(
    accountSettings,
    roster,
    activeRuntimeEnvironmentId
  )
  const nativeChatPreview = chatAction !== undefined

  const handleOpenChange = useCallback(
    (nextOpen: boolean): void => {
      setOpen(nextOpen)
      if (nextOpen) {
        if (!hasActiveRuntimeEnvironment) {
          void fetchInactiveClaudeAccountUsage(nativeChatPreview)
        }
        // Why reload: the login each account folder holds changes without a settings change.
        void loadAccounts().catch((error) => {
          console.error('Failed to load Claude accounts for status bar:', error)
        })
      }
    },
    [fetchInactiveClaudeAccountUsage, hasActiveRuntimeEnvironment, loadAccounts, nativeChatPreview]
  )

  const handleSelectAccount = async (
    accountId: string | null,
    target: CodexStatusRuntimeTarget
  ): Promise<void> => {
    if (isSwitching) {
      return
    }
    const previousActiveAccountId = getClaudeStatusActiveId(accountState, target)
    setIsSwitching(true)
    await runWithFinally(
      async () => {
        try {
          if (chatAction && !(await chatAction.canSwitch())) {
            toast.error(
              t(
                'components.native-chat.usageLimitActions.accountUnavailable',
                'This chat cannot move to another account. Hand it off to another agent instead.'
              )
            )
            return
          }
          const { runningSessions, ...next } = await selectClaudeProviderAccount(runtimeTarget, {
            accountId,
            runtime: target.runtime,
            wslDistro: target.wslDistro
          })
          recordFeatureInteraction('claude-account-switching')
          if (mountedRef.current) {
            setAccounts(next)
          }
          // Why: remote selections live on the server; local GlobalSettings are untouched, so refetching is pure churn.
          if (!hasActiveRuntimeEnvironment) {
            await fetchSettings()
          }
          const nextActiveAccountId = getClaudeStatusActiveId(next, target)
          if (runningSessions || (!chatAction && previousActiveAccountId !== nextActiveAccountId)) {
            handleRunningClaudeSessionsAfterSwitchLazily({
              owner: runtimeTarget,
              target,
              before: { state: accountState, accountId: previousActiveAccountId ?? null },
              after: { state: next, accountId: nextActiveAccountId ?? null },
              ...(runningSessions ? { hostMove: runningSessions } : {})
            })
          }
        } catch (error) {
          console.error('Failed to switch Claude account from status bar:', error)
          // Why Settings for a server: hidden sign-in runs on this device; the server's login prompt lives there.
          toastClaudeSwitchFailure(error, () =>
            hasActiveRuntimeEnvironment || !accountId
              ? openAccountSettings()
              : void handleSignIn(accountId)
          )
        }
      },
      () => {
        if (mountedRef.current) {
          setIsSwitching(false)
        }
      }
    )
  }

  const handleSelectRuntime = async (group: ClaudeStatusSwitchGroup): Promise<void> => {
    const currentKey = getClaudeStatusRuntimeKey(
      normalizeClaudeStatusRuntimeTarget(accountState, toCodexStatusRuntimeTarget(claudeTarget))
    )
    if (hasActiveRuntimeEnvironment || wslHostDistro !== null || group.key === currentKey) {
      return
    }
    try {
      await refreshClaudeRateLimitsForTarget(group.runtimeTarget)
    } catch (error) {
      console.error('Failed to switch Claude usage runtime:', error)
    }
  }

  const selectedRuntimeKey = getClaudeStatusRuntimeKey(
    normalizeClaudeStatusRuntimeTarget(accountState, toCodexStatusRuntimeTarget(claudeTarget))
  )
  // A focused WSL host's accounts are this desktop's for its distro, so that group always shows.
  const fallbackWslDistro =
    wslHostDistro ??
    getStatusBarPreferredWslDistro(settings, windowsTerminalCapabilities.wslDistros)
  const switchGroups = buildClaudeStatusSwitchGroups(
    accountState,
    toCodexStatusRuntimeTarget(claudeTarget),
    {
      fallbackWslDistro,
      includeFallbackWsl:
        wslHostDistro !== null ||
        (!hasActiveRuntimeEnvironment && shouldIncludeSettingsWslRuntime(settings)),
      hostLabel: providerAccountHostLabel
    }
  )
  const selectedGroup = chatOnHost
    ? switchGroups.find((group) => group.runtimeTarget.runtime === 'host')
    : (switchGroups.find((group) => group.key === selectedRuntimeKey) ?? switchGroups[0])
  const targets = selectedGroup?.targets ?? []
  const activeTarget = targets.find((target) => target.active)
  const live = claude && !chatAction ? findLiveUsage(rosterKnown ? targets : [], claude) : undefined

  const accountControl = providerChatAccountControl(
    'claude',
    chatAction,
    rosterLoaded,
    signedInClaudeAccountCount(roster),
    isSwitching
  )
  if (chatAction && ownerUsage.remoteUnreachable) {
    return null
  }
  if (accountControl?.add) {
    return runtimeTarget.kind === 'local' ? accountControl.button : null
  }

  const failure =
    claude?.usageMetadata?.authFailureAccount ?? claude?.usageMetadata?.attemptedAccount
  const activeFailure = failure
    ? activeTarget &&
      isSameUsageSlot(failure, { accountId: activeTarget.id, ...activeTarget.runtimeTarget })
    : live?.target?.active
  const activeSignIn = claudeAccountCardSignIn({
    compact: !chatAction,
    claude: chatAction || activeFailure ? claude : null,
    target: chatAction && hasActiveRuntimeEnvironment ? undefined : activeTarget,
    signingInId,
    disabled: isSwitching,
    // Why: the hidden sign-in runs on this device; a server's login runs from its Settings section.
    onSignIn: (accountId) => {
      if (hasActiveRuntimeEnvironment) {
        setOpen(false)
        openAccountSettings()
      } else {
        void handleSignIn(accountId)
      }
    }
  })
  const cached = new Map(
    (open ? inactiveClaudeAccounts : []).map((entry) => [entry.accountId, entry])
  )
  const rows = (open ? targets : []).map((target) => {
    const usageId = claudeRowUsageId(target)
    const inactiveUsage = usageId ? cached.get(usageId) : undefined
    const reading = live?.target === target ? live.limits : inactiveUsage?.rateLimits
    const hideUsage =
      (target.needsSignIn && !target.usableAccountId) ||
      (!chatAction && target.active && Boolean(activeSignIn))
    const showLimits = !hideUsage && live && reading && !isClaudeAccountNotChecked(reading)
    return {
      reading,
      showLimits,
      hideUsage,
      // Why: accounts.selectClaude takes no runtime, so clearing a remote WSL slot would clear the host's.
      target:
        hasActiveRuntimeEnvironment && target.id === null && target.runtimeTarget.runtime === 'wsl'
          ? { ...target, disabled: true, detail: claudeRemoteWslDefaultUnavailableMessage() }
          : target,
      inactiveUsage,
      // Why local only: the hidden sign-in runs on this device, not a remote server.
      signInId: target.needsSignIn && !hasActiveRuntimeEnvironment ? target.id : null
    }
  })
  const signedOutRows = rows.filter((row) => row.target.needsSignIn && !row.target.usableAccountId)
  const signedOutRowSet = new Set(signedOutRows)
  // Why not the hook: this runs after an early return, so it must stay a plain call.
  const notCheckedDescription = t(
    'auto.components.status.bar.tooltip.claude.waiting.label',
    'Updates when Claude runs'
  )
  const { onlyActiveAccount, hideInlineAccountLabel } = resolveClaudeLayout({
    liveTargetPresent: Boolean(live?.target),
    hasLive: Boolean(live),
    rosterKnown,
    chatOnRemote: Boolean(chatAction && hasActiveRuntimeEnvironment),
    activeSignIn,
    rows,
    owner,
    pausedAccounts: ownerUsage.pausedAccounts
  })
  const renderRow = ({
    target,
    inactiveUsage,
    reading,
    showLimits,
    hideUsage,
    signInId
  }: (typeof rows)[number]): React.JSX.Element => (
    <AccountSwitchRowItem
      label={target.label}
      detail={formatDetailWithPlan(target.detail ?? target.hint, chatAction ? null : reading)}
      active={target.active}
      paused={isPausedClaudeAccount(owner, ownerUsage.pausedAccounts, target)}
      key={`${selectedGroup?.key}:${target.id ?? 'system'}`}
      aria-description={
        !signInId &&
        claudeInactiveUsageId(target) &&
        !hasActiveRuntimeEnvironment &&
        !inactiveUsage?.isFetching &&
        reading &&
        isClaudeAccountNotChecked(reading)
          ? notCheckedDescription
          : undefined
      }
      disabled={
        isSwitching ||
        signingInId !== null ||
        // Current: only the account list lets the keyboard reach it, to read its limits.
        (target.active ? Boolean(chatAction) : signInId === null && target.disabled)
      }
      onSelect={(event) => {
        event.preventDefault()
        if (!target.active) {
          void (signInId
            ? handleSignIn(signInId)
            : handleSelectAccount(target.id, target.runtimeTarget))
        }
      }}
      action={
        !chatAction && target.active && activeSignIn ? (
          activeSignIn
        ) : signInId ? (
          <InlineUsageSignInAction
            accountLabel={target.label}
            isSigningIn={signingInId === signInId}
            disabled={isSwitching || signingInId !== null}
            onSignIn={() => void handleSignIn(signInId)}
          />
        ) : undefined
      }
    >
      {hideUsage ? null : showLimits && reading ? (
        <LiveAccountUsage
          limits={reading}
          fetching={
            reading === live?.limits ? reading.status === 'fetching' : inactiveUsage?.isFetching
          }
        />
      ) : (
        renderClaudeRowUsage(
          target,
          inactiveUsage,
          live?.target === target ? live.limits : null,
          hasActiveRuntimeEnvironment
        )
      )}
    </AccountSwitchRowItem>
  )

  return (
    <ProviderDetailsMenu
      provider={claude}
      variant={chatAction ? 'account' : 'limits'}
      singleAccount={hideInlineAccountLabel}
      hasSavedLimits={
        rosterKnown && rows.some((row) => row.showLimits && hasAccountLimits(row.reading))
      }
      accountLabel={
        chatAction && rosterKnown && !hasActiveRuntimeEnvironment ? activeTarget?.label : undefined
      }
      accountStatus={
        chatAction
          ? (activeSignIn ??
            (activeTarget?.needsSignIn ? (
              <div role="status" className="font-medium">
                {t('auto.components.status.bar.StatusBar.signedOutAccounts', 'Signed out')}
              </div>
            ) : undefined))
          : undefined
      }
      iconOnly={iconOnly}
      asSubmenu={asSubmenu}
      triggerContent={triggerContent}
      trigger={accountControl?.button}
      ariaLabel={t(
        'auto.components.status.bar.StatusBar.3dd7ddfae1',
        'Open Claude details and account switcher'
      )}
      topContent={
        // Why: runtime selection refreshes this desktop's own usage, so a remote owner has none here.
        chatAction || hasActiveRuntimeEnvironment || wslHostDistro !== null ? undefined : (
          <AccountRuntimeToggle
            groups={switchGroups}
            value={selectedGroup?.key ?? selectedRuntimeKey}
            onChange={(group) => void handleSelectRuntime(group)}
            ariaLabel={t('auto.components.status.bar.StatusBar.11e2354daf', 'Claude usage runtime')}
          />
        )
      }
      open={open}
      onOpenChange={handleOpenChange}
    >
      <AccountSwitchSection
        readings={
          live && [
            live.target ? null : live.limits,
            ...rows.map((row) => (rosterKnown && row.showLimits ? row.reading : null))
          ]
        }
        unlisted={live && !live.target && <UnlistedAccountUsage limits={live.limits} />}
        rosterKnown={rosterKnown}
        onlyActiveAccount={onlyActiveAccount}
        hideInlineAccountLabel={hideInlineAccountLabel}
        onOpenSettings={openAccountSettings}
      >
        {rows.filter((row) => !signedOutRowSet.has(row)).map(renderRow)}
        {signedOutRows.length > 0 ? (
          <>
            <AccountSwitchSignedOutHeading />
            {signedOutRows.map(renderRow)}
          </>
        ) : null}
      </AccountSwitchSection>
    </ProviderDetailsMenu>
  )
}
