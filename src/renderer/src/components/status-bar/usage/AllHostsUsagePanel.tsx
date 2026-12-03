import React, { useEffect, useMemo, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import {
  accountOwnerFor,
  wslHostDistroForTarget
} from '@/runtime/provider-accounts/ownership/wsl-host-account-owner'
import {
  emptyClaudeAccountsState,
  emptyCodexAccountsState,
  watchProviderAccounts,
  type ProviderAccountsSnapshot
} from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import { useAppStore } from '../../../store'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { UsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import type { StatusBarUsageMode } from '../../../../../shared/status-bar/status-bar-usage-mode'
import {
  getUsageWindowSections,
  hasUsageData
} from '../../../../../shared/agent-usage/display/usage-provider-windows'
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
import { formatResetCreditExpiry } from './provider-usage-panel'
import { hostUsageRows, type HostUsageRow } from './host-usage-rows'
import { isOwnerNotSetUpPlaceholder } from './owner-usage-rate-limits'
import { getUsageRosterRowState } from './usage-roster-row-state'
import { useAccountOwnerUsage, type OwnerUsageRateLimits } from './use-owner-usage-rate-limits'
import { useResetCountdownClock } from './useResetCountdownClock'

const LOCAL_TARGET: RuntimeClientTarget = { kind: 'local' }
const EMPTY_ROSTERS = { claude: emptyClaudeAccountsState(), codex: emptyCodexAccountsState() }

export type RenderHostUsageRow = (
  p: ProviderRateLimits,
  row: React.ReactNode,
  usage: OwnerUsageRateLimits
) => React.ReactNode

function rowCaption(row: HostUsageRow, t: Translate): string | null {
  const credits = row.limits.rateLimitResetCredits?.availableCount ?? 0
  return (
    [
      row.accountLabel,
      row.inactive ? t('usage.allHosts.notSelected', 'not selected') : null,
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
          )?.replace(/^\p{Lu}/u, (letter) => letter.toLocaleLowerCase())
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
  display,
  mode,
  renderRow,
  refreshers
}: {
  environmentId: string | null
  label: string
  localAccounts: ProviderAccountsSnapshot | null
  display: UsagePercentageDisplay
  mode: StatusBarUsageMode
  renderRow: RenderHostUsageRow
  refreshers: Map<string, () => Promise<void>>
}): React.JSX.Element | null {
  const t = useTranslate()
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
  const accountRows = (provider: 'claude' | 'codex') =>
    getOwnerAccountRows(
      provider,
      usage,
      localAccounts?.[provider] ?? EMPTY_ROSTERS[provider],
      EMPTY_ROSTERS[provider]
    )
  const status = usage.remoteUnreachable
    ? t('usage.allHosts.offline', 'Offline')
    : remote && !distro && usage.accounts === null
      ? t('usage.allHosts.connecting', 'Connecting…')
      : null
  // Why: an unreachable or still-connecting host has no readings it can vouch for yet.
  const rows = status
    ? []
    : hostUsageRows(providers, {
        claude: accountRows('claude'),
        codex: accountRows('codex')
      })
  const now = useResetCountdownClock(
    rows.flatMap((row) =>
      getUsageWindowSections(row.limits).flatMap((s) => (s.window ? [s.window.resetsAt] : []))
    )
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
            caption={rowCaption(row, t)}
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
  const [localAccounts, setLocalAccounts] = useState<ProviderAccountsSnapshot | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [refreshers] = useState(() => new Map<string, () => Promise<void>>())
  // Why: remote rosters ride each host's stream; this one labels the local accounts while open.
  useEffect(
    () =>
      watchProviderAccounts(LOCAL_TARGET, { onSnapshot: setLocalAccounts, onError: () => {} })
        .close,
    []
  )
  const refreshAll = () => {
    setRefreshing(true)
    void Promise.allSettled([
      refreshLocal(),
      ...[...refreshers.values()].map((refresh) => refresh())
    ]).then(() => setRefreshing(false))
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
