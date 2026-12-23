import React, { useEffect, useRef, useState } from 'react'
import { useShallow } from '@/store/shallow'
import { appStoreActions } from '@/store/actions'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import type { UsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import type { StatusBarUsageMode } from '../../../../../shared/status-bar/status-bar-usage-mode'
import { isRuntimeHostContactRevoked } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { getCodexStatusRuntimeLabel } from '../accounts/status-bar-runtime-targets'
import { UsagePopoverHeader, type UsageHostView } from './UsagePopoverHeader'
import { UsagePopoverFooter } from './UsagePopoverFooter'
import { useAllHostsLocalRoster } from './use-all-hosts-local-roster'
import { unpairedUsageDistros } from './host-usage-runtime-match'
import { HostUsageSection, type RenderHostUsageRow } from './HostUsageSection'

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
  const localDistros = useAppStoreKey(
    'rateLimits',
    useShallow((local) =>
      unpairedUsageDistros(
        local,
        environments.map(({ orcadDeployment }) =>
          orcadDeployment?.kind === 'wsl' ? orcadDeployment.distro : null
        )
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
  const sectionProps = {
    localAccounts,
    localRosterPending,
    display,
    mode: statusBarUsageMode,
    renderRow,
    refreshers,
    refreshingAll: refreshing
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
          {...sectionProps}
        />
        {localDistros.map((distro) => (
          <HostUsageSection
            key={`wsl:${distro}`}
            environmentId={null}
            localDistro={distro}
            label={getCodexStatusRuntimeLabel({ runtime: 'wsl', wslDistro: distro })}
            {...sectionProps}
          />
        ))}
        {environments.map((environment) => (
          <HostUsageSection
            key={environment.id}
            environmentId={environment.id}
            label={environment.name}
            {...sectionProps}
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
