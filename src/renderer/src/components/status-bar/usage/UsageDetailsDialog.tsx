import React, { useEffect, useMemo, useState } from 'react'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import type {
  AntigravityAccountUsage,
  ProviderRateLimits
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import { LOCAL_USAGE_READINGS_HOST_ID } from '#shared/agent-usage/rate-limits/usage-readings-types'
import type { UsagePercentageDisplay } from '#shared/agent-usage/display/usage-percentage-display'
import { getUsageWindowSections } from '#shared/agent-usage/display/usage-provider-windows'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import {
  emptyClaudeAccountsState,
  emptyCodexAccountsState
} from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS } from '../composition/status-bar-context-menu-policy'
import { isUsageDialogTarget, isUsageOptionsMenuTarget } from './status-bar-menu-handoff'
import type { OwnerUsageRateLimits } from './use-owner-usage-rate-limits'
import type { UsageMachineView } from './use-usage-host-options'
import { canOfferReset } from './usage-row-actions'
import { UsageDetailsSubContentView } from './UsageDetailsSubContent'
import { applyPausedAccountsToSections } from './use-usage-details-paused-accounts'
import {
  buildUsageDetailsSubmenuData,
  hasUsageDetailsChart
} from './usage-details-readings-fallback'
import { useUsageDetailsChartState } from './UsageDetailsViewPicker'
import { UsageDetailsDialogHeader } from './UsageDetailsControls'
import { useResetCountdownClock } from './useResetCountdownClock'
import { getOwnerAccountRows } from '../accounts/owner-account-rows'
import { useProviderAccountList } from '../accounts/use-provider-account-list'
import {
  getClaudeAccountRosterSyncKey,
  getClaudeAccountSettings
} from '../accounts/provider-account-sync-key'
import {
  buildCodexStatusSwitchGroups,
  normalizeCodexStatusRuntimeTarget,
  resolveCodexStatusAccountState
} from '../accounts/status-bar-codex-accounts'
import {
  buildClaudeStatusSwitchGroups,
  getClaudeStatusRuntimeKey,
  normalizeClaudeStatusRuntimeTarget,
  resolveClaudeStatusAccountState
} from '../accounts/status-bar-claude-accounts'
import {
  getCodexStatusRuntimeKey,
  toCodexStatusRuntimeTarget
} from '../accounts/status-bar-runtime-targets'
import { CodexResetActionButton, CodexResetConfirmation } from '../accounts/CodexResetCredits'
import { useCodexResetAction } from '../accounts/use-codex-reset-action'
import { useClaudeResetSlots } from '../accounts/claude-reset-slots'

type ProviderId = ProviderRateLimits['provider']

const EMPTY_CODEX_ACCOUNTS = emptyCodexAccountsState()
const EMPTY_CLAUDE_ACCOUNTS = emptyClaudeAccountsState()
const EMPTY_CODEX_LIMITS: ProviderRateLimits = {
  provider: 'codex',
  status: 'idle',
  session: null,
  weekly: null,
  updatedAt: 0,
  error: null
}

export function UsageDetailsDialog({
  open,
  onOpenChange,
  onCloseAutoFocus,
  providers,
  ownerUsage,
  display,
  canSignIn,
  onSignIn,
  onManageAccounts,
  onOpenAccounts,
  machine
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCloseAutoFocus: (event: Event) => void
  providers: readonly ProviderRateLimits[]
  ownerUsage: OwnerUsageRateLimits
  display: UsagePercentageDisplay
  canSignIn: (provider: ProviderId) => boolean
  onSignIn: (provider: ProviderId) => void
  onManageAccounts: () => void
  /** Absent when no host can open Settings. */
  onOpenAccounts?: (provider: ProviderId) => void
  machine?: UsageMachineView
}): React.JSX.Element {
  const t = useTranslate()
  const now = useResetCountdownClock(
    open
      ? providers.flatMap((provider) =>
          getUsageWindowSections(provider).map((section) => section.window?.resetsAt)
        )
      : [],
    open,
    true // The header and rows also show ages, such as "Updated 5m ago".
  )
  const settings = useAppStoreKey('settings')
  const codexSyncKey = useMemo(
    () =>
      !settings
        ? 'no-settings'
        : `${settings.activeCodexManagedAccountId ?? 'system'}:${JSON.stringify(settings.activeCodexManagedAccountIdsByRuntime ?? null)}:${settings.codexManagedAccounts.map((a) => `${a.id}:${a.updatedAt}`).join('|')}:${JSON.stringify(settings.managedAccountDisplayNames?.codex ?? null)}`,
    [settings]
  )
  const claudeSyncKey = useAppStoreKey('settings', getClaudeAccountRosterSyncKey)

  const owner = ownerUsage.owner
  const runtimeTarget = owner?.target ?? { kind: 'local' as const }
  const envId = runtimeTargetEnvironmentId(runtimeTarget)
  const wslHostDistro = owner?.wslHostDistro ?? null
  const antigravityTarget = ownerUsage.rateLimits.antigravityTarget
  const antigravityRuntime = wslHostDistro ? 'wsl' : (antigravityTarget?.runtime ?? 'host')
  const antigravityDistro = wslHostDistro ?? antigravityTarget?.wslDistro ?? null
  const antigravityProvider = providers.find((provider) => provider.provider === 'antigravity')
  const streamedRoster = ownerUsage.rateLimits.antigravityAccounts
  const needsAntigravityRoster =
    Boolean(antigravityProvider) &&
    !antigravityProvider?.usageMetadata?.unverifiableOwner &&
    !streamedRoster?.length &&
    !ownerUsage.remoteUnreachable
  const [rosterRead, setRosterRead] = useState<{
    key: string
    accounts?: AntigravityAccountUsage[] | null
  } | null>(null)
  const rosterKey = `${antigravityRuntime}:${antigravityDistro ?? ''}`
  const roster = rosterRead?.key === rosterKey ? rosterRead : null
  const antigravityRoster = roster?.accounts
  if (open && streamedRoster?.length && (!roster || antigravityRoster)) {
    setRosterRead({ key: rosterKey })
  }
  const waitingForRoster = owner !== null && needsAntigravityRoster && !roster

  // Why: the saved roster sizes the account list before quota readings arrive.
  useEffect(() => {
    if (!open || !owner || !waitingForRoster) {
      return
    }
    let cancelled = false
    void callRuntimeRpc<{ accountIds: string[] }>(
      owner.target,
      'accounts.antigravityList',
      { runtime: antigravityRuntime, wslDistro: antigravityDistro, rosterOnly: true },
      { timeoutMs: 2_000 }
    )
      .then(({ accountIds }) =>
        accountIds.map((accountId) => ({
          accountId,
          email: null,
          active: false,
          rateLimits: null
        }))
      )
      .catch(() => null)
      .then((accounts) => {
        if (!cancelled) {
          setRosterRead({ key: rosterKey, accounts })
        }
      })
    return () => {
      cancelled = true
    }
  }, [open, owner, waitingForRoster, antigravityRuntime, antigravityDistro, rosterKey])

  const chartState = useUsageDetailsChartState(
    open,
    owner ? (envId ?? LOCAL_USAGE_READINGS_HOST_ID) : null,
    wslHostDistro === null
  )
  const isRemote = envId !== null
  const localEnabled = owner !== null && (!ownerUsage.remoteOwner || wslHostDistro !== null)

  const { accounts: localCodex } = useProviderAccountList(
    'codex',
    runtimeTarget,
    codexSyncKey,
    EMPTY_CODEX_ACCOUNTS,
    localEnabled
  )
  const { accounts: localClaude } = useProviderAccountList(
    'claude',
    runtimeTarget,
    claudeSyncKey,
    EMPTY_CLAUDE_ACCOUNTS,
    localEnabled
  )

  useEffect(() => {
    if (open && localEnabled) {
      void appStoreActions.fetchInactiveCodexAccountUsage()
      void appStoreActions.fetchInactiveClaudeAccountUsage()
    }
  }, [open, localEnabled])

  const codexProvider = providers.find((p) => p.provider === 'codex') ?? null
  const claudeProvider = providers.find((p) => p.provider === 'claude') ?? null

  const codexInfo = useMemo(() => {
    const rows = getOwnerAccountRows('codex', ownerUsage, localCodex, EMPTY_CODEX_ACCOUNTS)
    const target = wslHostDistro
      ? { runtime: 'wsl' as const, wslDistro: wslHostDistro }
      : rows.usageTarget
    const state = resolveCodexStatusAccountState(settings, rows.roster, envId)
    const req = toCodexStatusRuntimeTarget(target)
    const key = getCodexStatusRuntimeKey(normalizeCodexStatusRuntimeTarget(state, req))
    const groups = buildCodexStatusSwitchGroups(state, req, {
      hostLabel: ownerUsage.remoteOwner?.label
    })
    const group = groups.find((g) => g.key === key) ?? groups[0]
    return { ...rows, target, group, activeTarget: group?.targets.find((item) => item.active) }
  }, [envId, localCodex, ownerUsage, settings, wslHostDistro])

  const claudeInfo = useMemo(() => {
    const rows = getOwnerAccountRows('claude', ownerUsage, localClaude, EMPTY_CLAUDE_ACCOUNTS)
    const target = wslHostDistro
      ? { runtime: 'wsl' as const, wslDistro: wslHostDistro }
      : rows.usageTarget
    const state = resolveClaudeStatusAccountState(
      isRemote ? null : getClaudeAccountSettings(settings),
      rows.roster,
      envId
    )
    const req = toCodexStatusRuntimeTarget(target)
    const key = getClaudeStatusRuntimeKey(normalizeClaudeStatusRuntimeTarget(state, req))
    const groups = buildClaudeStatusSwitchGroups(state, req, {
      hostLabel: ownerUsage.remoteOwner?.label
    })
    const group = groups.find((g) => g.key === key) ?? groups[0]
    return {
      ...rows,
      target,
      group,
      activeAccountId: state.activeAccountId,
      activeTarget: group?.targets.find((item) => item.active)
    }
  }, [envId, isRemote, localClaude, ownerUsage, settings, wslHostDistro])

  const codexReset = useCodexResetAction(
    codexProvider ?? EMPTY_CODEX_LIMITS,
    envId,
    isRemote ? ownerUsage.accounts : null,
    open,
    owner !== null &&
      codexProvider !== null &&
      wslHostDistro === null &&
      codexInfo.target.runtime !== 'wsl'
  )
  const codexResetButton =
    codexProvider &&
    codexReset.resetCreditCount !== null &&
    (codexReset.isRedeemingReset ||
      canOfferReset(codexProvider, {
        canRedeemReset: codexReset.canRedeemReset,
        isSelectedAccount: true
      })) ? (
      <CodexResetActionButton
        resetCreditCount={codexReset.resetCreditCount}
        isRedeemingReset={codexReset.isRedeemingReset}
        resetFailed={codexReset.resetFailed}
        disabled={codexReset.resetBlocked}
        onReset={codexReset.handleResetMenuSelect}
        stopRowEvents
      />
    ) : null

  const claudeReset = useClaudeResetSlots({
    claude: claudeProvider,
    hostEnvironmentId: envId,
    hostSnapshot: isRemote ? ownerUsage.accounts : null,
    hostLabel: ownerUsage.remoteOwner?.label,
    menuOpen: open,
    asSubmenu: false,
    disabled: owner === null || claudeProvider === null,
    isWsl: wslHostDistro !== null || claudeInfo.target.runtime === 'wsl',
    needsSignIn: Boolean(claudeInfo.activeTarget?.needsSignIn),
    activeAccountId: claudeInfo.activeAccountId,
    activeAccountLabel: claudeInfo.rosterKnown ? claudeInfo.activeTarget?.label : undefined,
    resolveHostAccountLabel: (id) => claudeInfo.group?.targets.find((item) => item.id === id)?.label
  })

  const { sections, lastUpdatedAt, isUpdating } = useMemo(() => {
    if (!open) {
      return { sections: [], lastUpdatedAt: null, isUpdating: false }
    }
    const built = buildUsageDetailsSubmenuData({
      providers,
      ownerUsage,
      antigravityRoster: antigravityRoster ?? undefined,
      codexInfo,
      claudeInfo,
      display,
      hostId: LOCAL_USAGE_READINGS_HOST_ID,
      readings: chartState.readings,
      now,
      t
    })
    return {
      ...built,
      sections: applyPausedAccountsToSections(built.sections, chartState.pausedAccounts, {
        codex: wslHostDistro === null && codexInfo.target.runtime === 'host',
        claude: wslHostDistro === null && claudeInfo.target.runtime === 'host',
        antigravity: antigravityRuntime !== 'wsl'
      })
    }
  }, [
    antigravityRoster,
    antigravityRuntime,
    chartState.pausedAccounts,
    chartState.readings,
    claudeInfo,
    codexInfo,
    display,
    now,
    open,
    ownerUsage,
    providers,
    t,
    wslHostDistro
  ])

  const codexConfirmAccountLabel = ownerUsage.remoteOwner
    ? codexInfo.group?.targets.find((item) => item.id === codexReset.confirmedResetAccountId)?.label
    : codexInfo.rosterKnown
      ? codexInfo.activeTarget?.label
      : undefined

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <UsageDetailsDialogFrame
        view={chartState.view}
        onViewChange={chartState.setView}
        hasCharts={!waitingForRoster && sections.some(hasUsageDetailsChart)}
        lastUpdatedAt={lastUpdatedAt}
        isUpdating={waitingForRoster || isUpdating}
        machine={machine}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        {waitingForRoster ? (
          <div className="h-24" aria-busy="true" />
        ) : (
          <UsageDetailsSubContentView
            sections={sections}
            reserveAntigravityAccounts={antigravityRoster === null}
            display={display}
            view={chartState.view}
            readings={chartState.readings}
            historyMessage={
              owner && !chartState.history
                ? t('auto.components.status.bar.UsageDetails.readingUsage', 'Reading usage…')
                : chartState.history?.tooOld && ownerUsage.remoteOwner
                  ? t('settings.pairedServerAccess.updateServer', 'Update Orca on {{server}}', {
                      server: ownerUsage.remoteOwner.label
                    })
                  : !chartState.readings && (isRemote || !owner)
                    ? t(
                        'auto.components.status.bar.UsageRosterPanel.usageUnavailable',
                        'Usage unavailable'
                      )
                    : undefined
            }
            historyLoading={!!owner && !chartState.history}
            now={now}
            canSignIn={canSignIn}
            onSignIn={onSignIn}
            onManageAccounts={onManageAccounts}
            onOpenAccounts={onOpenAccounts}
            resetActionByProvider={{ codex: codexResetButton, claude: claudeReset.rowAction }}
          />
        )}
      </UsageDetailsDialogFrame>
      {codexProvider ? (
        <CodexResetConfirmation
          open={codexReset.resetConfirmOpen}
          onOpenChange={codexReset.setResetConfirmOpen}
          skipFutureResetConfirm={codexReset.skipFutureResetConfirm}
          onSkipChange={codexReset.setSkipFutureResetConfirm}
          isRedeemingReset={codexReset.isRedeemingReset}
          onConfirm={codexReset.handleConfirmReset}
          accountLabel={codexConfirmAccountLabel}
          hostLabel={ownerUsage.remoteOwner?.label}
        />
      ) : null}
      {claudeReset.dialog}
    </Dialog>
  )
}

export function UsageDetailsDialogFrame({
  children,
  onCloseAutoFocus,
  ...header
}: React.ComponentProps<typeof UsageDetailsDialogHeader> & {
  onCloseAutoFocus?: (event: Event) => void
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <DialogContent
      {...STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS}
      showCloseButton={false}
      aria-describedby={undefined}
      surface="panel"
      className="flex max-h-[min(820px,90vh)] w-[min(980px,calc(100vw-3rem))] flex-col overflow-hidden sm:max-w-none"
      overlayClassName="group/usage-details"
      onOpenAutoFocus={(event) => {
        if (event.target instanceof HTMLElement) {
          event.preventDefault()
          event.target.focus()
        }
      }}
      onCloseAutoFocus={onCloseAutoFocus}
      onInteractOutside={(event) => {
        if (
          isUsageOptionsMenuTarget(event.target) ||
          (isUsageDialogTarget(event.target) &&
            event.target instanceof Element &&
            !event.target.classList.contains('group/usage-details'))
        ) {
          event.preventDefault()
        }
      }}
    >
      <UsageDetailsDialogHeader {...header} />
      {children}
    </DialogContent>
  )
}
