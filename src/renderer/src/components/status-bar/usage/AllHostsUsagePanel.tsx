import React, { useEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import {
  accountOwnerFor,
  wslHostDistroForTarget
} from '@/runtime/provider-accounts/ownership/wsl-host-account-owner'
import {
  emptyClaudeAccountsState,
  emptyCodexAccountsState,
  type ProviderAccountsSnapshot
} from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import { useAppStore } from '../../../store'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { UsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import type { StatusBarUsageMode } from '../../../../../shared/status-bar/status-bar-usage-mode'
import { hasUsageData } from '../../../../../shared/agent-usage/display/usage-provider-windows'
import { getOwnerAccountRows } from '../accounts/owner-account-rows'
import {
  ownerUsageSettings,
  selectRosterProviders
} from '../composition/status-bar-roster-providers'
import { ProviderDetailsMenu } from './ProviderDetailsMenu'
import { UsagePopoverHeader, type UsageHostView } from './UsagePopoverHeader'
import { UsagePopoverFooter } from './UsagePopoverFooter'
import { isRuntimeHostContactRevoked } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { UsageRow } from './UsageRosterPanel'
import { formatResetCreditExpiry, getWindowSections } from './provider-usage-panel'
import {
  getClaudeAccountRosterSyncKey,
  getCodexAccountRosterSyncKey
} from '../accounts/provider-account-sync-key'
import { hostUsageClockTimes, hostUsageRows, type HostUsageRow } from './host-usage-rows'
import { isOwnerNotSetUpPlaceholder } from './owner-usage-rate-limits'
import { getUsageRosterRowState } from './usage-roster-row-state'
import { useAccountOwnerUsage, type OwnerUsageRateLimits } from './use-owner-usage-rate-limits'
import { useResetCountdownClock } from './useResetCountdownClock'
import { finishMountedRefresh } from './finish-mounted-refresh'
import { watchAllHostsLocalRoster } from './watch-all-hosts-local-roster'

const LOCAL_TARGET: RuntimeClientTarget = { kind: 'local' }
const EMPTY_ROSTERS: ProviderAccountsSnapshot = {
  claude: emptyClaudeAccountsState(),
  codex: emptyCodexAccountsState(),
  rateLimits: null
}

export type RenderHostUsageRow = (
  p: ProviderRateLimits,
  row: React.ReactNode,
  usage: OwnerUsageRateLimits
) => React.ReactNode

function rowCaption(
  row: HostUsageRow,
  t: Translate,
  locale: string,
  now: number,
  rosterPending: boolean
): string | null {
  const reading = row.resetReading
  const sections = reading
    ? [
        ...getWindowSections({ ...reading, buckets: [] }, t),
        ...(reading.buckets?.length
          ? getWindowSections(
              { ...reading, session: null, weekly: null, fableWeekly: null, monthly: null },
              t
            )
          : [])
      ]
    : []
  const resetWindows = [
    ...new Set(
      sections
        .filter(({ window }) => window?.resetsAt != null && window.resetsAt <= now)
        .map(({ label }) => label)
    )
  ].join(', ')
  const credits = row.limits.rateLimitResetCredits?.availableCount ?? 0
  return (
    [
      row.accountLabel ??
        (row.limits.provider === 'claude' || row.limits.provider === 'codex'
          ? t('usage.allHosts.unknownAccount', 'Unknown account')
          : null),
      row.selectionUnknown
        ? rosterPending
          ? t('usage.allHosts.selectionUpdating', 'Selection updating')
          : t('usage.allHosts.selectionUnavailable', 'Selection unavailable')
        : row.inactive
          ? t('usage.allHosts.notSelected', 'not selected')
          : null,
      row.limits.provider === 'claude' || row.limits.provider === 'codex'
        ? row.lastUpdatedAt
          ? t('auto.components.stats.usageFormatters.updatedAt', 'Updated {{time}}', {
              time: new Date(row.lastUpdatedAt).toLocaleString(locale, {
                year: 'numeric',
                month: 'short',
                day: 'numeric',
                hour: 'numeric',
                minute: '2-digit'
              })
            })
          : t('auto.components.status.bar.tooltip.notYetUpdated', 'Not yet updated')
        : null,
      row.snapshotState === 'reset'
        ? t('usage.allHosts.awaitingRefresh', '{{windows}} awaiting refresh', {
            windows: resetWindows
          })
        : null,
      row.creditsExpired
        ? t('usage.allHosts.creditsAwaitingRefresh', 'Reset credits awaiting refresh')
        : null,
      row.snapshotState === 'stale' ? t('usage.allHosts.stale', 'Stale') : null,
      row.snapshotState === 'error'
        ? t('auto.components.status.bar.tooltip.e740f92596', 'Refresh failed')
        : null,
      credits > 0
        ? t(
            'auto.components.status.bar.tooltip.rateLimitResetsAvailable',
            '{{count}} rate-limit resets available',
            {
              count: credits,
              defaultValue_one: '{{count}} rate-limit reset available'
            }
          )
        : null,
      credits > 0
        ? formatResetCreditExpiry(
            row.limits.rateLimitResetCredits?.nextExpiresAt,
            credits,
            t
          )?.replace(/^\p{Lu}/u, (letter) => letter.toLocaleLowerCase(locale))
        : null
    ]
      .filter(Boolean)
      .join(' · ') || null
  )
}

function HostUsageSection({
  environmentId,
  label,
  localAccounts,
  localRosterPending,
  display,
  mode,
  renderRow,
  refreshers
}: {
  environmentId: string | null
  label: string
  localAccounts: ProviderAccountsSnapshot | null
  localRosterPending: boolean
  display: UsagePercentageDisplay
  mode: StatusBarUsageMode
  renderRow: RenderHostUsageRow
  refreshers: Map<string, () => Promise<void>>
}): React.JSX.Element | null {
  const t = useTranslate()
  const locale = useIntlLocale()
  const environments = useAppStore((s) => s.runtimeEnvironments)
  const local = useAppStore((s) => s.rateLimits)
  const settings = useAppStore((s) => s.settings)
  const statusBarItems = useAppStore((s) => s.statusBarItems)
  const detectedAgentIds = useAppStore((s) => s.detectedAgentIds)
  const target = useMemo<RuntimeClientTarget>(
    () => (environmentId ? { kind: 'environment', environmentId } : LOCAL_TARGET),
    [environmentId]
  )
  const distro = wslHostDistroForTarget(target, environments)
  const owner = useMemo(() => accountOwnerFor(target, distro), [target, distro])
  const usage = useAccountOwnerUsage(owner, local)
  const refreshRemote = usage.refreshRemote
  useEffect(() => {
    if (!environmentId || !refreshRemote) {
      return
    }
    refreshers.set(environmentId, refreshRemote)
    return () => {
      refreshers.delete(environmentId)
    }
  }, [environmentId, refreshRemote, refreshers])
  const remote = usage.remoteOwner !== null
  const providers = selectRosterProviders(
    usage.rateLimits,
    ownerUsageSettings(usage.rateLimits, settings, remote),
    statusBarItems,
    remote ? null : detectedAgentIds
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
      rosterKnown:
        rows.rosterKnown &&
        (remote && !distro
          ? true
          : localAccounts !== null && !localAccounts.failedProviders?.includes(provider))
    }
  }
  const status = usage.remoteUnreachable
    ? t('usage.allHosts.offline', 'Offline')
    : remote && !distro && usage.accounts === null
      ? t('usage.allHosts.connecting', 'Connecting…')
      : null
  const claude = accountRows('claude')
  const codex = accountRows('codex')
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
  return (
    <section data-usage-host={environmentId ?? 'local'}>
      <div className="flex min-w-0 items-baseline gap-1.5 px-3.5 pb-0.5 pt-2.5">
        <span className="truncate text-2xs font-semibold uppercase tracking-wider text-muted-foreground">
          {label}
        </span>
        {status ? <span className="truncate text-2xs text-muted-foreground">{status}</span> : null}
      </div>
      {rows.map((row) => {
        const rowNode = (
          <UsageRow
            p={row.limits}
            display={display}
            state={getUsageRosterRowState(row.limits, hasUsageData(row.limits), t)}
            showSignInAction={false}
            now={now}
            mode={mode}
            caption={rowCaption(row, t, locale, now, (!remote || !!distro) && localRosterPending)}
          />
        )
        if (isOwnerNotSetUpPlaceholder(row.limits)) {
          return (
            <div key={row.key} className="px-3.5 py-2.5">
              {rowNode}
            </div>
          )
        }
        return (
          <React.Fragment key={row.key}>
            {(!row.inactive && renderRow(row.limits, rowNode, usage)) || (
              <ProviderDetailsMenu
                provider={row.limits}
                asSubmenu
                triggerContent={rowNode}
                ariaLabel={t(
                  'auto.components.status.bar.UsageRosterPanel.openDetails',
                  'Open usage details'
                )}
              />
            )}
          </React.Fragment>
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
  onStatusBarUsageModeChange,
  renderRow,
  actionsAvailable,
  onUsageDetails,
  onManageAccounts
}: {
  onHostViewChange: (view: UsageHostView) => void
  display: UsagePercentageDisplay
  statusBarUsageMode: StatusBarUsageMode
  onStatusBarUsageModeChange: (mode: StatusBarUsageMode) => void
  renderRow: RenderHostUsageRow
  actionsAvailable: boolean
  onUsageDetails: () => void
  onManageAccounts: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const environments = useAppStore(
    useShallow((s) =>
      s.runtimeEnvironments.filter(
        (environment) =>
          !isRuntimeHostContactRevoked(s.runtimeStatusByEnvironmentId?.get(environment.id))
      )
    )
  )
  const refreshLocal = useAppStore((s) => s.refreshRateLimits)
  const [localState, setLocalState] = useState<{
    generation: number
    snapshot: ProviderAccountsSnapshot | null
  } | null>(null)
  const claudeSyncKey = useAppStore((s) => getClaudeAccountRosterSyncKey(s.settings))
  const codexSyncKey = useAppStore((s) => getCodexAccountRosterSyncKey(s.settings))
  const [rosterRevision, setRosterRevision] = useState(0)
  const rosterKey = JSON.stringify([claudeSyncKey, codexSyncKey, rosterRevision])
  const [rosterRequest, setRosterRequest] = useState({ key: rosterKey, generation: 0 })
  if (rosterRequest.key !== rosterKey) {
    setRosterRequest({ key: rosterKey, generation: rosterRequest.generation + 1 })
  }
  const localRosterPending =
    rosterRequest.key !== rosterKey || localState?.generation !== rosterRequest.generation
  const localAccounts = localRosterPending ? null : localState.snapshot
  const [refreshing, setRefreshing] = useState(false)
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const [refreshers] = useState(() => new Map<string, () => Promise<void>>())
  // Why: remote rosters ride each host's stream; this one labels the local accounts while open.
  useEffect(
    () =>
      watchAllHostsLocalRoster({
        onSnapshot: (snapshot) => setLocalState({ generation: rosterRequest.generation, snapshot }),
        onUnavailable: () => setLocalState({ generation: rosterRequest.generation, snapshot: null })
      }).close,
    [rosterRequest.generation]
  )
  const refreshAll = () => {
    setRosterRevision((revision) => revision + 1)
    setRefreshing(true)
    void Promise.allSettled([
      refreshLocal(),
      ...[...refreshers.values()].map((refresh) => refresh())
    ]).then(() => {
      finishMountedRefresh(mounted, () => setRefreshing(false))
    })
  }
  return (
    <div data-usage-all-hosts="" className="@container w-full text-xs">
      <UsagePopoverHeader
        hostView="all"
        onHostViewChange={onHostViewChange}
        statusBarUsageMode={statusBarUsageMode}
        onStatusBarUsageModeChange={onStatusBarUsageModeChange}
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
