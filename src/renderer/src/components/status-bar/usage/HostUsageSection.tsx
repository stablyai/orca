import React, { useEffect, useMemo } from 'react'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { getUsageProviderAccountsSectionId } from './usage-provider-settings-target'
import { appStoreActions } from '@/store/actions'
import { cn } from '@/lib/class-names'
import { runWithFinally } from '@/lib/run-with-finally'
import {
  currentOwnerAccountsStream,
  currentOwnerRefreshSnapshot,
  subscribeOwnerAccounts
} from '@/runtime/provider-accounts/observations/owner-accounts-stream'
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
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  ProviderRateLimits,
  RateLimitRuntimeTarget
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import type { UsagePercentageDisplay } from '#shared/agent-usage/display/usage-percentage-display'
import type { StatusBarUsageMode } from '#shared/status-bar/status-bar-usage-mode'
import { hasUsageData } from '#shared/agent-usage/display/usage-provider-windows'
import { getOwnerAccountRows } from '../accounts/owner-account-rows'
import { isStatusBarItemAvailable } from '../composition/status-bar-agent-gating'
import { buildStatusBarUsageSettings } from '../composition/status-bar-provider-visibility'
import { selectRosterProviders } from '../composition/status-bar-roster-providers'
import {
  ProviderDetailsMenu,
  UsageProviderRefreshContext,
  type UsageProviderRefresh
} from './ProviderDetailsMenu'
import { useProviderUsageRefresh } from './UsageRefreshButton'
import { needsUsageRefresh } from './usage-row-actions'
import { needsSavedClaudeRefresh } from './saved-claude-refresh'
import { UsageRow } from './UsageRosterPanel'
import { hostUsageClockTimes, hostUsageRows, pairedNativeUsageRows } from './host-usage-rows'
import { hostUsageRowCaption } from './host-usage-row-caption'
import { describeUnverifiableOwner, isOwnerNotSetUpPlaceholder } from './owner-usage-rate-limits'
import { getUsageRosterRowState } from './usage-roster-row-state'
import {
  getUsageOwnerHostScope,
  useAccountOwnerUsage,
  type OwnerUsageRateLimits
} from './use-owner-usage-rate-limits'
import { useResetCountdownClock } from './useResetCountdownClock'
import { localUsageDistro } from './host-usage-runtime-match'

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

export function HostUsageSection({
  environmentId,
  localDistro,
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
  localDistro?: string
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
    refreshers.set(environmentId, async () => {
      if (distro || !statusBarItems.includes('claude')) {
        await refreshRemote()
        return
      }
      // Keep observing this host through the explicit request even if the menu closes.
      const release = subscribeOwnerAccounts(environmentId, () => {})
      await runWithFinally(async () => {
        const connection = currentOwnerAccountsStream(environmentId)
        const reply = await refreshRemote()
        // The stream may have superseded the direct reply with a newer observation or a failure.
        const current = reply && currentOwnerRefreshSnapshot(environmentId, connection)
        if (current && needsSavedClaudeRefresh(current)) {
          await refreshRemote(['claude'], 'claude', { fallbackToBroad: false })
        }
      }, release)
    })
    return () => {
      refreshers.delete(environmentId)
    }
  }, [distro, environmentId, refreshRemote, refreshers, statusBarItems])
  const remote = usage.remoteOwner !== null
  const hostDetectedAgentIds = remote ? null : detectedAgentIds
  const disabledTuiAgents = remote ? undefined : settings?.disabledTuiAgents
  // A local distro reuses only the providers the desktop is already reading there.
  const items = localDistro
    ? statusBarItems.filter(
        (id) =>
          (id === 'claude' || id === 'codex') &&
          localUsageDistro(local, id)?.toLowerCase() === localDistro.toLowerCase()
      )
    : statusBarItems
  const { rosterProviders: providers } = selectRosterProviders(
    usage.rateLimits,
    buildStatusBarUsageSettings({
      rateLimits: usage.rateLimits,
      settings,
      remoteOwned: remote,
      isWslOwner: usage.remoteOwner?.wslDistro !== undefined,
      detectedAgentIds: hostDetectedAgentIds
    }),
    items,
    hostDetectedAgentIds,
    disabledTuiAgents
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
      ...(remote || localDistro ? {} : { usageTarget: HOST_RUNTIME, liveTarget: rows.usageTarget }),
      ...(localDistro ? { verifiedDistro: localDistro } : {}),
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
  const accounts = { claude, codex }
  const cached = [...claude.inactiveAccounts, ...codex.inactiveAccounts]
  const clockReadings = [
    ...providers,
    ...cached.flatMap((entry) => (entry.rateLimits ? [entry.rateLimits] : []))
  ]
  const now = useResetCountdownClock(hostUsageClockTimes(clockReadings), true, true)
  // Saved logins can have readings without a CLI on PATH, but still respect disabled agents.
  const showAccounts = (id: 'claude' | 'codex') =>
    items.includes(id) && isStatusBarItemAvailable(id, null, null, disabledTuiAgents)
  const visibleAccounts = {
    ...(showAccounts('claude') ? { claude } : {}),
    ...(showAccounts('codex') ? { codex } : {})
  }
  // Only a paired desktop owns both caches. A paired distro uses this computer's WSL rows.
  const rows = status ? [] : hostUsageRows(providers, visibleAccounts, now)
  if (!status && remote && !distro) {
    rows.push(...pairedNativeUsageRows(visibleAccounts, now))
  }
  if (rows.length === 0 && !status) {
    return null
  }
  const refreshContext = hostRefreshContext(
    handleRefreshProvider,
    isProviderRefreshInFlight,
    providers
  )
  return (
    <section data-usage-host={environmentId ?? localDistro ?? 'local'}>
      <div className="flex min-w-0 items-baseline gap-1.5 px-3.5 pb-0.5 pt-2.5">
        <span className="truncate text-2xs font-semibold uppercase tracking-wider text-muted-foreground">
          {label}
        </span>
        {status ? (
          <span
            className={cn(
              'min-w-0 text-2xs text-muted-foreground',
              !usage.accountsManagedByDesktop && 'truncate'
            )}
          >
            {status}
          </span>
        ) : null}
      </div>
      {rows.map((row) => {
        const provider = row.limits.provider
        const account =
          provider === 'claude' || provider === 'codex' ? accounts[provider] : undefined
        // Why: refresh and reset act on the live reading's account, so only a row it backs offers them.
        const ownReading =
          !row.inactive &&
          !row.nativeSnapshot &&
          !isOwnerNotSetUpPlaceholder(row.limits) &&
          account?.liveTarget?.runtime !== 'wsl'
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
        // An unpinned switcher can infer a different distro from the saved logins.
        const canSwitch = account?.usageTarget.runtime !== 'wsl' || !!row.pinnedWslDistro
        return (
          <UsageProviderRefreshContext.Provider key={row.key} value={refreshContext}>
            {(canSwitch && renderRow(row.limits, rowNode, usage, buildRow)) || details}
          </UsageProviderRefreshContext.Provider>
        )
      })}
    </section>
  )
}
