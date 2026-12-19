import { useLatchedOpen } from '@/app-shell/root-surfaces/use-latched-open'
import React, { useCallback, useMemo, useState, useSyncExternalStore } from 'react'
import { Plug, ChevronDown, ChevronRight, LoaderCircle } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useAppStoreKey, useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { useQuietPortScan } from '@/lib/workspace-ports/use-quiet-port-scan'
import { useWorktreeById } from '@/store/workspaces/selection/use-selected-worktree'
import { WorkspaceUrlRow } from '@/components/workspace-url-row'
import {
  getUnavailableWorkspacePortHosts,
  type WorkspacePortHostRef
} from '@/lib/workspace-ports/workspace-port-host-availability'
import { translateLocalExecutionHostLabel } from '@/runtime/hosts/display/execution-host-label'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { getHostSettingOverride } from '../../../../../shared/execution-host/host-setting-overrides'
import {
  formatRelayedWslHostLabel,
  relayedWslHostsSnapshot,
  subscribeRelayedWslHosts
} from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import { getLocalExecutionHostLabel } from '../../../../../shared/execution-host/execution-host'
import {
  getExternalWorkspacePorts,
  getWorkspacePortGroups
} from '@/lib/workspace-ports/workspace-port-groups'
import { SelectedTextCopyMenu } from '@/components/clipboard/SelectedTextCopyMenu'
import { STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS } from '../composition/status-bar-context-menu-policy'
import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'
import { RecoverableRenderErrorBoundary } from '@/components/error-boundaries/RecoverableRenderErrorBoundary'
import { PortRowSkeleton, WorkspaceGroupRowsSkeleton } from './ports-status-popover-row-skeletons'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'

// Port rows carry the open/kill/browser actions; they load on the trigger's hover, focus or press, not at startup.
const loadPortRows = () => import('./ports-status-popover-rows')
const WorkspaceGroupRows = lazyWithPreload(
  () => loadPortRows().then((module) => ({ default: module.WorkspaceGroupRows })),
  { reloadKey: 'ports-status-popover-rows', canRecover: () => false }
)
const PortRow = lazyWithPreload(
  () => loadPortRows().then((module) => ({ default: module.PortRow })),
  { reloadKey: 'ports-status-popover-rows', canRecover: () => false }
)
const preloadPortRows = (): void => {
  WorkspaceGroupRows.preload()
  PortRow.preload()
}

const selectValue = <T,>(value: T): T => value

export const PortsStatusSegment = React.memo(function PortsStatusSegment(): React.JSX.Element {
  const t = useTranslate()
  const scan = useAppStoreKey(
    'workspacePortScan',
    (workspacePortScan) => workspacePortScan?.result ?? null
  )
  const refreshing = useAppStoreKey('workspacePortScanRefreshing')
  const [open, setOpen] = useState(false)
  const [tooltipOpen, setTooltipOpen] = useState(false)
  const hasOpened = useLatchedOpen(open)
  const activeWorktreeId = useAppStoreKeyWhen(hasOpened, 'activeWorktreeId', selectValue, null)
  const activeWorkspaceUrl = useWorktreeById(activeWorktreeId)?.workspaceUrl
  const scansByKey = useAppStoreKey('workspacePortScansByKey')
  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments')
  const hostSettingOverrides = useAppStoreKey(
    'settings',
    (settings) => settings?.hostSettingOverrides
  )
  const relayedHosts = useSyncExternalStore(
    subscribeRelayedWslHosts,
    relayedWslHostsSnapshot,
    relayedWslHostsSnapshot
  )
  const recordFeatureInteraction = appStoreActions.recordFeatureInteraction
  const [externalOpen, setExternalOpen] = useState(false)
  const openScanPending = useQuietPortScan(open ? 'all' : tooltipOpen ? 'tooltip' : null)

  const multiHost = Object.keys(scansByKey).length > 1
  const workspaceGroups = useMemo(() => getWorkspacePortGroups(scansByKey), [scansByKey])
  const externalPorts = useMemo(() => getExternalWorkspacePorts(scansByKey), [scansByKey])
  const unavailableHosts = useMemo(() => getUnavailableWorkspacePortHosts(scansByKey), [scansByKey])
  const hostLabel = useCallback(
    (host: WorkspacePortHostRef, scanKey: string) => {
      if (host.kind === 'unknown') {
        return scanKey
      }
      const override = getHostSettingOverride(
        { hostSettingOverrides },
        getRuntimeTargetHostId(host),
        'displayLabel'
      )
      if (override) {
        return override
      }
      if (host.kind === 'local') {
        // Name the scanned host’s OS, not the paired web client’s userAgent.
        const platform = scansByKey[scanKey]?.platform
        return translateLocalExecutionHostLabel(
          getLocalExecutionHostLabel(platform === 'unknown' ? null : platform),
          t
        )
      }
      const relay = relayedHosts.get(host.environmentId)
      const name = runtimeEnvironments
        .find(
          (environment) => environment.id === (relay?.pairedEnvironmentId ?? host.environmentId)
        )
        ?.name.trim()
      return relay
        ? formatRelayedWslHostLabel(relay.distro, name || relay.pairedName, t)
        : name || host.environmentId
    },
    [hostSettingOverrides, relayedHosts, runtimeEnvironments, scansByKey, t]
  )
  const workspacePortCount = workspaceGroups.reduce((count, group) => count + group.ports.length, 0)
  const totalCount = workspacePortCount + externalPorts.length
  const scanPlatform = scan?.platform
  const scanUnavailableReason = scan?.unavailableReason
  const unavailableNotices = useMemo<PortScanUnavailableNotice[]>(() => {
    if (unavailableHosts.length > 0) {
      return unavailableHosts.map((entry) => ({
        id: entry.scanKey,
        host: hostLabel(entry.host, entry.scanKey),
        reason: entry.reason
      }))
    }
    // Why: a projection published without per-host scans has no host to name.
    return scanUnavailableReason && scanPlatform !== undefined
      ? [{ id: 'projection', host: scanPlatform, reason: scanUnavailableReason }]
      : []
  }, [hostLabel, scanPlatform, scanUnavailableReason, unavailableHosts])
  // Only replace an empty list with failure copy; retained last-good ports must remain visible beside their counts.
  const noticeReplacesList = Boolean(scan?.unavailableReason) && totalCount === 0
  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      setOpen(nextOpen)
      if (nextOpen) {
        recordFeatureInteraction('ports')
      }
    },
    [recordFeatureInteraction]
  )

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <Tooltip onOpenChange={setTooltipOpen}>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <button
              type="button"
              {...STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS}
              onPointerEnter={preloadPortRows}
              onPointerDown={preloadPortRows}
              onTouchStart={preloadPortRows}
              onFocus={preloadPortRows}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded px-1 py-0.5 hover:bg-accent/70"
              aria-label={t(
                'auto.components.status.bar.PortsStatusSegment.portsAria',
                'Ports, {{count}} workspace ports',
                { count: workspacePortCount, defaultValue_one: 'Ports, {{count}} workspace port' }
              )}
            >
              {refreshing ? (
                <LoaderCircle className="-mx-0.5 size-3 animate-spin text-muted-foreground" />
              ) : (
                <Plug className="-mx-0.5 size-3 text-muted-foreground" />
              )}
              <span className="text-[11px] font-medium tabular-nums text-muted-foreground">
                {workspacePortCount}
              </span>
            </button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={6}>
          {externalPorts.length > 0
            ? t(
                'auto.components.status.bar.PortsStatusSegment.portsTooltipWithExternal',
                'Ports — {{count}} workspace ports · {{externalCount}} external',
                {
                  count: workspacePortCount,
                  externalCount: externalPorts.length,
                  defaultValue_one: 'Ports — {{count}} workspace port · {{externalCount}} external'
                }
              )
            : t(
                'auto.components.status.bar.PortsStatusSegment.portsTooltip',
                'Ports — {{count}} workspace ports',
                { count: workspacePortCount, defaultValue_one: 'Ports — {{count}} workspace port' }
              )}
        </TooltipContent>
      </Tooltip>

      {hasOpened ? (
        <PopoverContent
          side="top"
          align="end"
          sideOffset={8}
          {...STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS}
          className="w-[24rem] max-w-[calc(100vw-2rem)] p-0"
          onOpenAutoFocus={(event) => event.preventDefault()}
        >
          <SelectedTextCopyMenu>
            <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-1.5">
              <div className="flex min-w-0 items-center gap-1.5 text-[11px] font-medium text-foreground">
                <Plug className="size-3 shrink-0 text-muted-foreground" />
                <span className="truncate">
                  {t('auto.components.status.bar.PortsStatusSegment.c22ea609fd', 'Ports')}
                </span>
              </div>
              <span className="text-[11px] tabular-nums text-muted-foreground">
                {t(
                  'auto.components.status.bar.PortsStatusSegment.2b84c4d11f',
                  '{{value0}} workspace · {{value1}} external',
                  { value0: workspacePortCount, value1: externalPorts.length }
                )}
              </span>
            </div>

            {unavailableNotices.length > 0 && !noticeReplacesList && (
              <PortScanUnavailableNotices
                notices={unavailableNotices}
                className="border-b border-border/40 px-3 py-1.5 text-[11px] text-muted-foreground"
              />
            )}

            {noticeReplacesList ? (
              <PortScanUnavailableNotices
                notices={unavailableNotices}
                className="px-3 py-3 text-xs text-muted-foreground"
              />
            ) : (
              <div className="max-h-[28rem] overflow-y-auto scrollbar-sleek">
                {activeWorktreeId && activeWorkspaceUrl && (
                  <div className="border-b border-border/40 p-1">
                    <WorkspaceUrlRow worktreeId={activeWorktreeId} url={activeWorkspaceUrl} />
                  </div>
                )}
                {workspaceGroups.length > 0 ? (
                  <RecoverableRenderErrorBoundary
                    boundaryId="status-bar.ports-workspace-rows"
                    surface="overlay"
                    compact
                  >
                    {workspaceGroups.map((group) => (
                      <WorkspaceGroupRows.WithFallback
                        key={group.key}
                        recoveryEnabled={false}
                        fallback={<WorkspaceGroupRowsSkeleton group={group} />}
                        group={group}
                        hostLabel={
                          multiHost ? hostLabel(group.runtimeTarget, group.scanKey) : undefined
                        }
                      />
                    ))}
                  </RecoverableRenderErrorBoundary>
                ) : (
                  <div className="px-3 py-4 text-center text-xs text-muted-foreground">
                    {refreshing || openScanPending
                      ? t(
                          'auto.components.status.bar.PortsStatusSegment.c174bbbfed',
                          'Scanning for workspace ports...'
                        )
                      : t(
                          'auto.components.status.bar.PortsStatusSegment.3a87d54dfb',
                          'No workspace ports detected'
                        )}
                  </div>
                )}

                <section className="border-t border-border/60">
                  <button
                    type="button"
                    className="sticky top-0 z-10 flex w-full items-center gap-1.5 border-b border-border/40 bg-popover px-3 py-2 text-left text-[11px] font-medium uppercase tracking-[0.05em] text-muted-foreground hover:bg-[color-mix(in_srgb,var(--accent)_50%,var(--popover))] hover:text-foreground"
                    aria-expanded={externalOpen}
                    onClick={() => {
                      recordFeatureInteraction('ports')
                      setExternalOpen((value) => !value)
                    }}
                  >
                    <span className="min-w-0 truncate">
                      {t(
                        'auto.components.status.bar.PortsStatusSegment.7dac3ecc9d',
                        'External Ports'
                      )}
                    </span>
                    <span className="ml-auto shrink-0 font-mono text-[10px]">
                      {externalPorts.length}
                    </span>
                    {externalOpen ? (
                      <ChevronDown className="size-3 shrink-0" />
                    ) : (
                      <ChevronRight className="size-3 shrink-0" />
                    )}
                  </button>
                  {externalOpen && (
                    <div className="px-1 pb-1">
                      {externalPorts.length > 0 ? (
                        <RecoverableRenderErrorBoundary
                          boundaryId="status-bar.ports-external-rows"
                          surface="overlay"
                          compact
                        >
                          {externalPorts.map(({ key, scanKey, port, runtimeTarget }) => (
                            <PortRow.WithFallback
                              key={key}
                              recoveryEnabled={false}
                              fallback={<PortRowSkeleton port={port} />}
                              port={port}
                              runtimeTarget={runtimeTarget}
                              hostLabel={multiHost ? hostLabel(runtimeTarget, scanKey) : undefined}
                            />
                          ))}
                        </RecoverableRenderErrorBoundary>
                      ) : (
                        <div className="px-2 py-2 text-xs text-muted-foreground">
                          {t(
                            'auto.components.status.bar.PortsStatusSegment.4ebf90c12e',
                            'No external ports detected'
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </section>
              </div>
            )}
          </SelectedTextCopyMenu>
        </PopoverContent>
      ) : null}
    </Popover>
  )
})

type PortScanUnavailableNotice = { id: string; host: string; reason: string }

function PortScanUnavailableNotices({
  notices,
  className
}: {
  notices: PortScanUnavailableNotice[]
  className: string
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className={className}>
      {notices.map((notice) => (
        <div key={notice.id} className="truncate">
          {t(
            'auto.components.status.bar.PortsStatusSegment.95495019ed',
            'Port scan unavailable on {{value0}}: {{value1}}',
            { value0: notice.host, value1: notice.reason }
          )}
        </div>
      ))}
    </div>
  )
}
