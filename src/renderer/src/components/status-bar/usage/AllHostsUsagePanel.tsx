import React, { useEffect, useMemo, useRef, useState } from 'react'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { getUsageProviderAccountsSectionId } from './usage-provider-settings-target'
import { useShallow } from '@/store/shallow'
import { appStoreActions } from '@/store/actions'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import {
  accountOwnerFor,
  wslHostDistroForTarget
} from '@/runtime/provider-accounts/ownership/wsl-host-account-owner'
import {
  emptyClaudeAccountsState,
  emptyCodexAccountsState,
  type ProviderAccountsSnapshot
} from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  ProviderRateLimits,
  RateLimitRuntimeTarget
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { UsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import type { StatusBarUsageMode } from '../../../../../shared/status-bar/status-bar-usage-mode'
import { hasUsageData } from '../../../../../shared/agent-usage/display/usage-provider-windows'
import { getOwnerAccountRows } from '../accounts/owner-account-rows'
import { buildStatusBarUsageSettings } from '../composition/status-bar-provider-visibility'
import { selectRosterProviders } from '../composition/status-bar-roster-providers'
import {
  ProviderDetailsMenu,
  UsageProviderRefreshContext,
  type UsageProviderRefresh
} from './ProviderDetailsMenu'
import { UsagePopoverHeader, type UsageHostView } from './UsagePopoverHeader'
import { UsagePopoverFooter } from './UsagePopoverFooter'
import { useProviderUsageRefresh } from './UsageRefreshButton'
import { needsUsageRefresh } from './usage-row-actions'
import { isRuntimeHostContactRevoked } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { UsageRow } from './UsageRosterPanel'
import { hostUsageClockTimes, hostUsageRows } from './host-usage-rows'
import { hostUsageRowCaption } from './host-usage-row-caption'
import { describeUnverifiableOwner, isOwnerNotSetUpPlaceholder } from './owner-usage-rate-limits'
import { getUsageRosterRowState } from './usage-roster-row-state'
import {
  getUsageOwnerHostScope,
  useAccountOwnerUsage,
  type OwnerUsageRateLimits
} from './use-owner-usage-rate-limits'
import { useResetCountdownClock } from './useResetCountdownClock'
import { useAllHostsLocalRoster } from './use-all-hosts-local-roster'

const LOCAL_TARGET: RuntimeClientTarget = { kind: 'local' }
const HOST_RUNTIME: RateLimitRuntimeTarget = { runtime: 'host', wslDistro: null }
const EMPTY_ROSTERS: ProviderAccountsSnapshot = {
  claude: emptyClaudeAccountsState(),
  codex: emptyCodexAccountsState(),
  rateLimits: null
}

export type RenderHostUsageRow = (
  p: ProviderRateLimits,
  row: React.ReactNode,
  usage: OwnerUsageRateLimits,
  renderRowWithAction: (action: React.ReactNode) => React.ReactNode
) => React.ReactNode

/** Row refresh for one host section; the status lets a provider that is already fetching show it. */
function hostRefreshContext(
  refreshProvider: (provider: ProviderRateLimits['provider']) => Promise<void>,
  isRefreshInFlight: (
    provider: ProviderRateLimits['provider'],
    status?: ProviderRateLimits['status']
  ) => boolean,
  providers: readonly ProviderRateLimits[]
): UsageProviderRefresh {
  return {
    onRefreshProvider: (provider) => void refreshProvider(provider),
    isProviderRefreshing: (provider) =>
      isRefreshInFlight(provider, providers.find((entry) => entry.provider === provider)?.status)
  }
}

function HostUsageSection({
  environmentId,
  label,
  localAccounts,
  localRosterPending,
  display,
  mode,
  renderRow,
  refreshers,
  refreshingAll
}: {
  environmentId: string | null
  label: string
  localAccounts: ProviderAccountsSnapshot | null
  localRosterPending: boolean
  display: UsagePercentageDisplay
  mode: StatusBarUsageMode
  renderRow: RenderHostUsageRow
  refreshers: Map<string, () => Promise<void>>
  refreshingAll: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const locale = useIntlLocale()
  const environments = useAppStoreKey('runtimeEnvironments')
  const local = useAppStoreKey('rateLimits')
  const settings = useAppStoreKey('settings')
  const statusBarItems = useAppStoreKey('statusBarItems')
  const detectedAgentIds = useAppStoreKey('detectedAgentIds')
  const refreshProviderUsage = appStoreActions.refreshProviderUsage
  const target = useMemo<RuntimeClientTarget>(
    () => (environmentId ? { kind: 'environment', environmentId } : LOCAL_TARGET),
    [environmentId]
  )
  const distro = wslHostDistroForTarget(target, environments)
  const owner = useMemo(() => accountOwnerFor(target, distro), [target, distro])
  const usage = useAccountOwnerUsage(owner, local)
  const refreshRemote = usage.refreshRemote
  const hostScope = getUsageOwnerHostScope(usage.remoteOwner)
  // Why: a row's refresh re-reads this section's host, never the focused one.
  const { handleRefreshProvider, isProviderRefreshing: isProviderRefreshInFlight } =
    useProviderUsageRefresh({
      canRefresh: hostScope !== null,
      isAllRefreshing: refreshingAll,
      refreshRemote,
      refreshLocal: refreshProviderUsage
    })
  useEffect(() => {
    if (!environmentId || !refreshRemote) {
      return
    }
    let registered = true
    refreshers.set(environmentId, async () => {
      await refreshRemote()
      // Only an explicit Claude request reads saved logins. This desktop already reads WSL accounts.
      if (registered && !distro && statusBarItems.includes('claude')) {
        await refreshRemote(['claude'], 'claude', { fallbackToBroad: false })
      }
    })
    return () => {
      registered = false
      refreshers.delete(environmentId)
    }
  }, [distro, environmentId, refreshRemote, refreshers, statusBarItems])
  const remote = usage.remoteOwner !== null
  const hostDetectedAgentIds = remote ? null : detectedAgentIds
  const providers = selectRosterProviders(
    usage.rateLimits,
    buildStatusBarUsageSettings({
      rateLimits: usage.rateLimits,
      settings,
      remoteOwned: remote,
      isWslOwner: usage.remoteOwner?.wslDistro !== undefined,
      detectedAgentIds: hostDetectedAgentIds
    }),
    statusBarItems,
    hostDetectedAgentIds
  )
  const accountRows = <P extends 'claude' | 'codex'>(provider: P) => {
    const rows = getOwnerAccountRows(
      provider,
      usage,
      localAccounts?.[provider] ?? EMPTY_ROSTERS[provider],
      EMPTY_ROSTERS[provider]
    )
    return {
      ...rows,
      // Why: This computer lists native accounts; a reading for a picked WSL runtime belongs to that distro.
      ...(remote ? {} : { usageTarget: HOST_RUNTIME, liveTarget: rows.usageTarget }),
      rosterKnown:
        rows.rosterKnown &&
        (remote && !distro
          ? true
          : localAccounts !== null && !localAccounts.failedProviders?.includes(provider))
    }
  }
  const status = usage.remoteUnreachable
    ? t('usage.allHosts.offline', 'Offline')
    : usage.accountsManagedByDesktop
      ? describeUnverifiableOwner(label, 'accounts-managed-by-desktop', t)
      : remote && !distro && usage.accounts === null
        ? t('usage.allHosts.connecting', 'Connecting…')
        : null
  const claude = accountRows('claude')
  const codex = accountRows('codex')
  const liveTargets = { claude: claude.liveTarget, codex: codex.liveTarget }
  const cached = [...claude.inactiveAccounts, ...codex.inactiveAccounts]
  const clockReadings = [
    ...providers,
    ...cached.flatMap((entry) => (entry.rateLimits ? [entry.rateLimits] : []))
  ]
  const now = useResetCountdownClock(hostUsageClockTimes(clockReadings))
  // An unreachable or still-connecting host has no readings it can vouch for yet.
  const rows = status
    ? []
    : hostUsageRows(
        providers,
        {
          ...(statusBarItems.includes('claude') ? { claude } : {}),
          ...(statusBarItems.includes('codex') ? { codex } : {})
        },
        now
      )
  if (rows.length === 0 && !status) {
    return null
  }
  const refreshContext = hostRefreshContext(
    handleRefreshProvider,
    isProviderRefreshInFlight,
    providers
  )
  return (
    <section data-usage-host={environmentId ?? 'local'}>
      <div className="flex min-w-0 items-baseline gap-1.5 px-3.5 pb-0.5 pt-2.5">
        <span className="truncate text-2xs font-semibold uppercase tracking-wider text-muted-foreground">
          {label}
        </span>
        {status ? <span className="min-w-0 text-2xs text-muted-foreground">{status}</span> : null}
      </div>
      {rows.map((row) => {
        const provider = row.limits.provider
        const liveTarget =
          provider === 'claude' || provider === 'codex' ? liveTargets[provider] : undefined
        // Why: refresh and reset act on the live reading's account, so only a row it backs offers them.
        const ownReading =
          !row.inactive && !isOwnerNotSetUpPlaceholder(row.limits) && liveTarget?.runtime !== 'wsl'
        const buildRow = (action?: React.ReactNode): React.ReactNode => (
          <UsageRow
            p={row.limits}
            display={display}
            state={getUsageRosterRowState(row.limits, hasUsageData(row.limits), t)}
            showSignInAction={false}
            now={now}
            mode={mode}
            caption={hostUsageRowCaption(
              row,
              t,
              locale,
              now,
              (!remote || !!distro) && localRosterPending
            )}
            onRefresh={
              ownReading &&
              needsUsageRefresh(row.resetReading ?? row.limits, now, !!row.resetReading)
                ? () => refreshContext.onRefreshProvider(provider)
                : undefined
            }
            isRefreshing={ownReading && refreshContext.isProviderRefreshing(provider)}
            action={action}
          />
        )
        const rowNode = buildRow()
        if (isOwnerNotSetUpPlaceholder(row.limits)) {
          const sectionId = getUsageProviderAccountsSectionId(provider)
          return (
            <DropdownMenuItem
              key={row.key}
              disabled={!hostScope}
              className="w-full cursor-pointer rounded-none px-3.5 py-2.5"
              onSelect={() => {
                if (hostScope) {
                  appStoreActions.openSettingsTarget({
                    pane: 'accounts',
                    repoId: null,
                    hostScope,
                    ...(sectionId ? { sectionId } : {})
                  })
                  appStoreActions.openSettingsPage()
                }
              }}
            >
              {rowNode}
            </DropdownMenuItem>
          )
        }
        const details = (
          <ProviderDetailsMenu
            provider={row.limits}
            asSubmenu
            triggerContent={rowNode}
            ariaLabel={t(
              'auto.components.status.bar.UsageRosterPanel.openDetails',
              'Open usage details'
            )}
          />
        )
        if (!ownReading) {
          return <React.Fragment key={row.key}>{details}</React.Fragment>
        }
        return (
          <UsageProviderRefreshContext.Provider key={row.key} value={refreshContext}>
            {renderRow(row.limits, rowNode, usage, buildRow) || details}
          </UsageProviderRefreshContext.Provider>
        )
      })}
    </section>
  )
}

/** Every host's usage at once: a section per paired host, a row per account it reads. */
export function AllHostsUsagePanel({
  onHostViewChange,
  display,
  statusBarUsageMode,
  renderRow,
  actionsAvailable,
  onUsageDetails,
  onManageAccounts
}: {
  onHostViewChange: (view: UsageHostView) => void
  display: UsagePercentageDisplay
  statusBarUsageMode: StatusBarUsageMode
  renderRow: RenderHostUsageRow
  actionsAvailable: boolean
  onUsageDetails: () => void
  onManageAccounts: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const environments = useAppStoreFields(
    ['runtimeEnvironments', 'runtimeStatusByEnvironmentId'],
    useShallow((s) =>
      s.runtimeEnvironments.filter(
        (environment) =>
          !isRuntimeHostContactRevoked(s.runtimeStatusByEnvironmentId?.get(environment.id))
      )
    )
  )
  const refreshLocal = appStoreActions.refreshRateLimits
  const fetchInactiveClaude = appStoreActions.fetchInactiveClaudeAccountUsage
  const fetchInactiveCodex = appStoreActions.fetchInactiveCodexAccountUsage
  const { localAccounts, localRosterPending, refreshRoster } = useAllHostsLocalRoster()
  const [refreshing, setRefreshing] = useState(false)
  const refreshPending = useRef(false)
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  // Why: this computer's saved accounts have no reading until asked; each provider publishes on its own.
  useEffect(() => {
    void fetchInactiveClaude(false)
    void fetchInactiveCodex()
  }, [fetchInactiveClaude, fetchInactiveCodex])
  const [refreshers] = useState(() => new Map<string, () => Promise<void>>())
  const refreshAll = () => {
    if (refreshPending.current) {
      return
    }
    refreshPending.current = true
    refreshRoster()
    setRefreshing(true)
    void Promise.allSettled([
      refreshLocal(),
      fetchInactiveClaude(false, true),
      fetchInactiveCodex(true),
      ...[...refreshers.values()].map((refresh) => refresh())
    ]).then(() => {
      refreshPending.current = false
      if (mounted.current) {
        setRefreshing(false)
      }
    })
  }
  return (
    <div data-usage-all-hosts="" className="@container w-full text-xs">
      <UsagePopoverHeader
        hostView="all"
        onHostViewChange={onHostViewChange}
        isRefreshing={refreshing}
        onRefresh={refreshAll}
      />
      <div className="scrollbar-sleek max-h-[60vh] overflow-y-auto border-t border-border/70 pb-1.5">
        <HostUsageSection
          environmentId={null}
          label={t('usage.allHosts.thisComputer', 'This computer')}
          localAccounts={localAccounts}
          localRosterPending={localRosterPending}
          display={display}
          mode={statusBarUsageMode}
          renderRow={renderRow}
          refreshers={refreshers}
          refreshingAll={refreshing}
        />
        {environments.map((environment) => (
          <HostUsageSection
            key={environment.id}
            environmentId={environment.id}
            label={environment.name}
            localAccounts={localAccounts}
            localRosterPending={localRosterPending}
            display={display}
            mode={statusBarUsageMode}
            renderRow={renderRow}
            refreshers={refreshers}
            refreshingAll={refreshing}
          />
        ))}
      </div>
      <UsagePopoverFooter
        actionsAvailable={actionsAvailable}
        onUsageDetails={onUsageDetails}
        onManageAccounts={onManageAccounts}
      />
    </div>
  )
}
