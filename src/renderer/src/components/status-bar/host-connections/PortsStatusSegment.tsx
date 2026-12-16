import { useLatchedOpen } from '@/app-shell/root-surfaces/use-latched-open'
import React, { useCallback, useMemo, useState } from 'react'
import { Plug, ChevronDown, ChevronRight, LoaderCircle } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useQuietPortScan } from '@/lib/workspace-ports/use-quiet-port-scan'
import { useWorktreeRuntimeTarget } from '@/runtime/rpc/targets/use-worktree-runtime-target'
import { getExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { runtimeRpcTargetForAuthorityKey } from '@/runtime/rpc/targets/runtime-client-target'
import {
  getUnavailableWorkspacePortHosts,
  workspacePortScanKeyForHost,
  type WorkspacePortHostRef
} from '@/lib/workspace-ports/workspace-port-host-availability'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { SettingsHostScopePicker } from '../../settings/host-scope/SettingsHostScopePicker'
import { useWindowHostChoice } from '../host-picker/use-window-host-choice'
import { getLocalExecutionHostLabel } from '../../../../../shared/execution-host/execution-host'
import {
  getExternalWorkspacePorts,
  getWorkspacePortGroups
} from '@/lib/workspace-ports/workspace-port-groups'
import { SelectedTextCopyMenu } from '@/components/clipboard/SelectedTextCopyMenu'
import { STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS } from '../composition/status-bar-context-menu-policy'
import { PortRow, WorkspaceGroupRows } from './ports-status-popover-rows'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'

/** The picked host while it is still paired; otherwise the focused workspace's host. */
function pickedPortsTarget(
  hostChoice: string | null,
  runtimeEnvironments: readonly { id: string }[],
  workspaceTarget: RuntimeClientTarget | null
): RuntimeClientTarget {
  if (hostChoice === 'local') {
    return { kind: 'local' }
  }
  if (hostChoice && runtimeEnvironments.some((env) => env.id === hostChoice)) {
    return { kind: 'environment', environmentId: hostChoice }
  }
  return workspaceTarget ?? { kind: 'local' }
}

export const PortsStatusSegment = React.memo(function PortsStatusSegment(): React.JSX.Element {
  const t = useTranslate()
  const mergedScan = useAppStoreKey(
    'workspacePortScan',
    (workspacePortScan) => workspacePortScan?.result ?? null
  )
  const refreshing = useAppStoreKey('workspacePortScanRefreshing')
  const [open, setOpen] = useState(false)
  const hasOpened = useLatchedOpen(open)
  const activeWorktreeId = useAppStoreKey('activeWorktreeId', (activeWorktreeId) =>
    hasOpened ? activeWorktreeId : null
  )
  const scansByKey = useAppStoreKey('workspacePortScansByKey')
  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments')
  const recordFeatureInteraction = appStoreActions.recordFeatureInteraction
  const [externalOpen, setExternalOpen] = useState(false)
  const { pending: openScanPending, scan: scanOnOpen } = useQuietPortScan()
  const runtimeTarget = useWorktreeRuntimeTarget(activeWorktreeId)
  const [hostChoice, chooseHost] = useWindowHostChoice('orca.statusBar.ports.host')
  const selectedTarget = useMemo(
    () => pickedPortsTarget(hostChoice, runtimeEnvironments, runtimeTarget),
    [hostChoice, runtimeEnvironments, runtimeTarget]
  )
  const selectedScanKey = workspacePortScanKeyForHost(selectedTarget)
  const scan = scansByKey[selectedScanKey] ?? null

  // The status bar counts every host; the popover lists the picked one.
  const triggerGroups = useMemo(() => getWorkspacePortGroups(mergedScan), [mergedScan])
  const triggerExternalCount = useMemo(
    () => getExternalWorkspacePorts(mergedScan).length,
    [mergedScan]
  )
  const triggerWorkspaceCount = triggerGroups.reduce(
    (count, group) => count + group.ports.length,
    0
  )
  const workspaceGroups = useMemo(() => getWorkspacePortGroups(scan), [scan])
  const externalPorts = useMemo(() => getExternalWorkspacePorts(scan), [scan])
  const unavailableHosts = useMemo(
    () =>
      getUnavailableWorkspacePortHosts(scansByKey).filter(
        (entry) => entry.scanKey === selectedScanKey
      ),
    [scansByKey, selectedScanKey]
  )
  const hostLabel = useCallback(
    (host: WorkspacePortHostRef, hostScanKey: string, platform: NodeJS.Platform | null) => {
      if (host.kind === 'local') {
        // Name the scanned host’s OS, not the paired web client’s userAgent.
        return getLocalExecutionHostLabel(platform)
      }
      if (host.kind === 'unknown') {
        return hostScanKey
      }
      return (
        runtimeEnvironments.find((environment) => environment.id === host.environmentId)?.name ??
        host.environmentId
      )
    },
    [runtimeEnvironments]
  )
  const workspacePortCount = workspaceGroups.reduce((count, group) => count + group.ports.length, 0)
  const totalCount = workspacePortCount + externalPorts.length
  const scanPlatform = scan?.platform
  const scanUnavailableReason = scan?.unavailableReason
  const unavailableNotices = useMemo<PortScanUnavailableNotice[]>(() => {
    if (unavailableHosts.length > 0) {
      return unavailableHosts.map((entry) => ({
        id: entry.scanKey,
        host: hostLabel(entry.host, entry.scanKey, entry.platform),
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
      if (!nextOpen) {
        return
      }
      recordFeatureInteraction('ports')
      // Read the workspace host at open: activeWorktreeId stays unsubscribed until the first open.
      const state = useAppStore.getState()
      const workspaceTarget = runtimeRpcTargetForAuthorityKey(
        getExecutionHostIdForWorktree(state, state.activeWorktreeId)
      )
      // Refresh on open to close the quiet 30-second poll window without flashing icons.
      scanOnOpen(pickedPortsTarget(hostChoice, state.runtimeEnvironments, workspaceTarget))
    },
    [recordFeatureInteraction, hostChoice, scanOnOpen]
  )
  const pickHost = useCallback(
    (target: RuntimeClientTarget) => {
      chooseHost(target.kind === 'local' ? 'local' : target.environmentId)
      scanOnOpen(target)
    },
    [chooseHost, scanOnOpen]
  )
  const selectedHostName =
    selectedTarget.kind === 'local'
      ? getLocalExecutionHostLabel(scan?.platform === 'unknown' ? null : (scan?.platform ?? null))
      : (runtimeEnvironments.find((env) => env.id === selectedTarget.environmentId)?.name ??
        selectedTarget.environmentId)
  // A paired server whose runtime never answered a port scan is too old to list its ports.
  const needsUpdate =
    selectedTarget.kind === 'environment' && scan === null && !openScanPending && !refreshing

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <button
              type="button"
              {...STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded px-1 py-0.5 hover:bg-accent/70"
              aria-label={t(
                'auto.components.status.bar.PortsStatusSegment.portsAria',
                'Ports, {{count}} workspace ports',
                {
                  count: triggerWorkspaceCount,
                  defaultValue_one: 'Ports, {{count}} workspace port'
                }
              )}
            >
              {refreshing ? (
                <LoaderCircle className="-mx-0.5 size-3 animate-spin text-muted-foreground" />
              ) : (
                <Plug className="-mx-0.5 size-3 text-muted-foreground" />
              )}
              <span className="text-[11px] font-medium tabular-nums text-muted-foreground">
                {triggerWorkspaceCount}
              </span>
            </button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={6}>
          {triggerExternalCount > 0
            ? t(
                'auto.components.status.bar.PortsStatusSegment.portsTooltipWithExternal',
                'Ports — {{count}} workspace ports · {{externalCount}} external',
                {
                  count: triggerWorkspaceCount,
                  externalCount: triggerExternalCount,
                  defaultValue_one: 'Ports — {{count}} workspace port · {{externalCount}} external'
                }
              )
            : t(
                'auto.components.status.bar.PortsStatusSegment.portsTooltip',
                'Ports — {{count}} workspace ports',
                {
                  count: triggerWorkspaceCount,
                  defaultValue_one: 'Ports — {{count}} workspace port'
                }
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
                {runtimeEnvironments.length > 0 ? (
                  <SettingsHostScopePicker
                    scope={{ target: selectedTarget, available: true }}
                    environments={runtimeEnvironments}
                    onChoose={pickHost}
                  />
                ) : null}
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

            {needsUpdate ? (
              <div className="px-3 py-3 text-xs text-muted-foreground">
                {t(
                  'auto.components.status.bar.PortsStatusSegment.needsUpdate',
                  'Ports on {{host}} need an Orca update',
                  { host: selectedHostName }
                )}
              </div>
            ) : noticeReplacesList ? (
              <PortScanUnavailableNotices
                notices={unavailableNotices}
                className="px-3 py-3 text-xs text-muted-foreground"
              />
            ) : (
              <div className="max-h-[28rem] overflow-y-auto scrollbar-sleek">
                {workspaceGroups.length > 0 ? (
                  workspaceGroups.map((group) => (
                    <WorkspaceGroupRows
                      key={group.worktreeId}
                      group={group}
                      activeWorktreeId={activeWorktreeId}
                    />
                  ))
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
                        externalPorts.map((port) => (
                          <PortRow
                            key={port.id}
                            port={port}
                            activeWorktreeId={activeWorktreeId}
                            external
                          />
                        ))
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
