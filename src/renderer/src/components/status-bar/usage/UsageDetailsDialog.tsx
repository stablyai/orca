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
import { UsageDetailsCodexReset } from './UsageDetailsCodexReset'
import { UsageDetailsSubContentView } from './UsageDetailsSubContent'
import { useWaitingUsageSections } from './use-waiting-usage-sections'
import { applyPausedAccountsToSections } from './use-usage-details-paused-accounts'
import {
  buildUsageDetailsSubmenuData,
  hasUsageDetailsChart
} from './usage-details-readings-fallback'
import { useUsageDetailsChartState } from './UsageDetailsViewPicker'
import { UsageDetailsDialogHeader } from './UsageDetailsControls'
import { useResetCountdownClock } from './useResetCountdownClock'
import { getAccountOwnerKey, getOwnerAccountRows } from '../accounts/owner-account-rows'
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

type ProviderId = ProviderRateLimits['provider']

const EMPTY_CODEX_ACCOUNTS = emptyCodexAccountsState()
const EMPTY_CLAUDE_ACCOUNTS = emptyClaudeAccountsState()

export function UsageDetailsDialog({
  open,
  onOpenChange,
  onCloseAutoFocus,
  providers,
  pendingProviders,
  expectedProviders,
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
  /** Those the machine has read; the pending ones wait. */
  providers: readonly ProviderRateLimits[]
  pendingProviders: readonly ProviderId[]
  expectedProviders: readonly ProviderId[]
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
  const ownerKey = owner ? getAccountOwnerKey(owner) : 'none'
  const rosterKey = `${ownerKey}:${antigravityRuntime}:${antigravityDistro ?? ''}`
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
    wslHostDistro === null,
    ownerUsage.remoteUnreachable
  )
  const isRemote = envId !== null
  const localEnabled = owner !== null && (!ownerUsage.remoteOwner || wslHostDistro !== null)

  const { accounts: localCodex, accountsSettled: codexSettled } = useProviderAccountList(
    'codex',
    runtimeTarget,
    codexSyncKey,
    EMPTY_CODEX_ACCOUNTS,
    localEnabled
  )
  const { accounts: localClaude, accountsSettled: claudeSettled } = useProviderAccountList(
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

  // A list not read yet would draw one row, then grow into its accounts.
  const unsettled = new Set<ProviderId>([
    ...(waitingForRoster ? (['antigravity'] as const) : []),
    ...(localEnabled && !codexSettled ? (['codex'] as const) : []),
    ...(localEnabled && !claudeSettled ? (['claude'] as const) : [])
  ])
  const unsettledProviders = providers.flatMap(({ provider }) =>
    unsettled.has(provider) ? [provider] : []
  )
  const {
    sections: built,
    lastUpdatedAt,
    isUpdating
  } = useMemo(() => {
    if (!open) {
      return { sections: [], lastUpdatedAt: null, isUpdating: false }
    }
    const next = buildUsageDetailsSubmenuData({
      providers,
      ownerUsage,
      antigravityRoster: antigravityRoster ?? undefined,
      codexInfo,
      claudeInfo,
      display,
      hostId: LOCAL_USAGE_READINGS_HOST_ID,
      readings: chartState.readings,
      readingsPending: chartState.readingsPending,
      now,
      t
    })
    return {
      ...next,
      sections: applyPausedAccountsToSections(next.sections, chartState.pausedAccounts, {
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
    chartState.readingsPending,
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

  const sections = useWaitingUsageSections(
    built.filter((section) => !unsettled.has(section.provider)),
    open ? [...pendingProviders, ...unsettledProviders] : [],
    open ? [...expectedProviders, ...unsettledProviders] : []
  )
  const isWaiting = pendingProviders.length > 0 || unsettledProviders.length > 0

  const historyMessage =
    chartState.history?.tooOld && ownerUsage.remoteOwner
      ? t('settings.pairedServerAccess.updateServer', 'Update Orca on {{server}}', {
          server: ownerUsage.remoteOwner.label
        })
      : !chartState.readings && (isRemote || !owner)
        ? t('auto.components.status.bar.UsageRosterPanel.usageUnavailable', 'Usage unavailable')
        : undefined

  const codexConfirmAccountLabel = (hostAccountId: string | null): string | undefined =>
    ownerUsage.remoteOwner
      ? codexInfo.group?.targets.find((item) => item.id === hostAccountId)?.label
      : codexInfo.rosterKnown
        ? codexInfo.activeTarget?.label
        : undefined

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <UsageDetailsDialogFrame
        view={chartState.view}
        onViewChange={chartState.setView}
        hasCharts={sections.some(hasUsageDetailsChart)}
        lastUpdatedAt={lastUpdatedAt}
        isUpdating={isWaiting || isUpdating}
        machine={machine}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <UsageDetailsSubContentView
          sections={sections}
          isWaiting={isWaiting}
          machineKey={ownerKey}
          reserveAntigravityAccounts={antigravityRoster === null}
          display={display}
          view={chartState.view}
          readings={chartState.readings}
          historyMessage={historyMessage}
          historyPending={chartState.readingsPending}
          now={now}
          canSignIn={canSignIn}
          onSignIn={onSignIn}
          onManageAccounts={onManageAccounts}
          onOpenAccounts={onOpenAccounts}
          resetActionByProvider={{
            codex: codexProvider ? (
              <UsageDetailsCodexReset
                key={ownerKey}
                codex={codexProvider}
                environmentId={envId}
                hostSnapshot={isRemote ? ownerUsage.accounts : null}
                enabled={
                  owner !== null && wslHostDistro === null && codexInfo.target.runtime !== 'wsl'
                }
                hostLabel={ownerUsage.remoteOwner?.label}
                accountLabel={codexConfirmAccountLabel}
              />
            ) : null
          }}
        />
      </UsageDetailsDialogFrame>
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
