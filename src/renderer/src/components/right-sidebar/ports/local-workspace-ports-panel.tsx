import React, { useCallback, useMemo, useState } from 'react'
import { RefreshCw, Server } from 'lucide-react'
import { toast } from 'sonner'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useActiveWorktree } from '@/store/workspaces/selection/use-selected-worktree'
import { cn } from '@/lib/class-names'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import {
  killWorkspacePortForTarget,
  openWorkspacePortInBrowser,
  refreshWorkspacePortScanAfterStop
} from '@/lib/workspace-ports/workspace-port-actions'
import { workspacePortScanKeyForTarget } from '@/lib/workspace-ports/workspace-port-scan-requests'
import { refreshWorkspacePortScanForTarget } from '@/lib/workspace-ports/workspace-port-scan-refresh'
import { useSharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { resolvePortOpenInOrcaBrowser } from '@/lib/workspace-ports/workspace-port-browser-open'
import { resolveLocalhostLabelRouteForPort } from '@/lib/workspace-ports/workspace-port-localhost-label-selector'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { WorkspacePort } from '#shared/workspace/ports/workspace-ports'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import {
  getLocalWorkspacePortSections,
  shouldShowLocalWorkspacePortSections
} from './local-workspace-port-sections'
import { useQuietPortScan } from '@/lib/workspace-ports/use-quiet-port-scan'
import { LocalPortSection } from './local-port-section'
import { LocalPortDetailsDialog } from './local-port-details-dialog'
import { PortScanUnavailableNote } from './port-scan-unavailable-note'
import { SshForwardedPortsSection } from './ssh-forwarded-ports-section'
import { RelayedForwardsHostNote } from './relayed-forwards-host-note'
import { SshPortForwardDialog, type PortForwardDialogState } from './ssh-port-forward-dialog'
import {
  portForwardKey,
  portForwardRemoteHost
} from '@/lib/workspace-ports/port-forward-remote-host'
import { portForwardOwnerKey, type PortForwardOwner } from './port-forward-owner'
import {
  adjustPortRefreshBusy,
  isScanRefreshBusy,
  type PortRefreshBusy
} from './port-panel-refresh-busy'
import type { PortForwardEntry } from '#shared/remote-runtime/ssh/ssh-types'
import { useRuntimeEnvironmentCapability } from '@/runtime/rpc/compatibility/use-runtime-environment-capability'
import { NETWORK_PORT_FORWARD_RUNTIME_CAPABILITY } from '#shared/remote-runtime/protocol/workspace-ports-runtime-capabilities'
import { appStoreActions } from '@/store/actions'

const NO_FORWARDS: readonly PortForwardEntry[] = []

export function LocalWorkspacePortsPanel({
  isVisible,
  runtimeTarget,
  sshForwardTargetId = null,
  forwardEnvironmentId = null
}: {
  isVisible: boolean
  /** The endpoint that owns the active workspace, even if the sidebar is focused elsewhere. */
  runtimeTarget: RuntimeClientTarget | null
  /** A managed server's SSH host, whose connection carries this client's forwards. */
  sshForwardTargetId?: string | null
  /** A paired server whose own connection carries this client's forwards. */
  forwardEnvironmentId?: string | null
}): React.JSX.Element {
  const t = useTranslate()
  const activeWorktree = useActiveWorktree()
  // Use workspace repoId directly because folder workspaces have only a synthetic ID, not a repo row.
  const activeRepoId = activeWorktree?.repoId ?? null
  const createBrowserTab = appStoreActions.createBrowserTab
  const setRemoteBrowserPageHandle = appStoreActions.setRemoteBrowserPageHandle
  const scansByKey = useAppStoreKey('workspacePortScansByKey')
  // The store flag is shared with the status bar. This panel's button follows only its own host.
  const [refreshBusy, setRefreshBusy] = useState<PortRefreshBusy>(() => new Map())
  const replaceWorkspacePortScans = appStoreActions.replaceWorkspacePortScans
  const setWorkspacePortScanRefreshing = appStoreActions.setWorkspacePortScanRefreshing
  const [detailsPort, setDetailsPort] = useState<WorkspacePort | null>(null)
  const [forwardDialog, setForwardDialog] = useState<PortForwardDialogState>({ mode: 'closed' })
  const forwardOwner = useMemo<PortForwardOwner | null>(
    () =>
      sshForwardTargetId
        ? { kind: 'ssh', targetId: sshForwardTargetId }
        : forwardEnvironmentId
          ? { kind: 'runtime', environmentId: forwardEnvironmentId }
          : null,
    [forwardEnvironmentId, sshForwardTargetId]
  )
  const forwards = useAppStoreKey('portForwardsByConnection', (portForwardsByConnection) =>
    forwardOwner
      ? (portForwardsByConnection[portForwardOwnerKey(forwardOwner)] ?? NO_FORWARDS)
      : NO_FORWARDS
  )
  // Older servers have no network.portForward, and web clients can't listen here, so neither offers Forward.
  const serverForwards = useRuntimeEnvironmentCapability(
    window.api.runtimeEnvironments.portForwards ? forwardEnvironmentId : null,
    NETWORK_PORT_FORWARD_RUNTIME_CAPABILITY
  )
  const sshConnected = useAppStoreKey(
    'sshConnectionStates',
    (sshConnectionStates) =>
      sshForwardTargetId !== null &&
      sshConnectionStates.get(sshForwardTargetId)?.status === 'connected'
  )
  const canForward = forwardOwner?.kind === 'ssh' ? sshConnected : serverForwards
  const showForwarded =
    forwardOwner !== null && (forwardOwner.kind === 'ssh' || serverForwards || forwards.length > 0)
  const forwardedKeys = useMemo(
    () => new Set(forwards.map((entry) => portForwardKey(entry.remoteHost, entry.remotePort))),
    [forwards]
  )
  const [collapsedSections, setCollapsedSections] = useState<Record<string, boolean>>({
    other: true,
    external: true
  })

  const sharedHost = useSharedBotHostOf(
    runtimeTarget ? getRuntimeTargetHostId(runtimeTarget) : 'local'
  )
  // Copy into a string. The compiler treats the imported scan key as a value that could be mutated later.
  const scanKey =
    runtimeTarget && !sharedHost ? String(workspacePortScanKeyForTarget(runtimeTarget)) : null
  const refreshing = isScanRefreshBusy(refreshBusy, scanKey)
  const detailsScopeKey = `${activeWorktree?.id ?? ''}:${scanKey ?? ''}`
  const [detailsScope, setDetailsScope] = useState(detailsScopeKey)
  // Reset during render so returning to a workspace cannot reopen its old details.
  if (detailsScope !== detailsScopeKey) {
    setDetailsScope(detailsScopeKey)
    setDetailsPort(null)
  }

  const refresh = useCallback(() => {
    if (!activeRepoId || !runtimeTarget || !scanKey) {
      return
    }
    setRefreshBusy((current) => adjustPortRefreshBusy(current, scanKey, 1))
    setWorkspacePortScanRefreshing(true)
    void refreshWorkspacePortScanForTarget({
      runtimeTarget,
      fresh: true,
      replaceWorkspacePortScans,
      getWorkspacePortScansByKey: () => useAppStore.getState().workspacePortScansByKey,
      onError: (description) => {
        toast.error(
          translate(
            'auto.components.right.sidebar.PortsPanel.a00f3a2840',
            'Failed to refresh ports'
          ),
          { description }
        )
      }
    }).finally(() => {
      setRefreshBusy((current) => adjustPortRefreshBusy(current, scanKey, -1))
      setWorkspacePortScanRefreshing(false)
    })
  }, [
    activeRepoId,
    runtimeTarget,
    scanKey,
    replaceWorkspacePortScans,
    setWorkspacePortScanRefreshing
  ])

  // Scope WorkspacePortScanner's shared 30s results instead of starting another poll loop.
  const displayScan = isVisible && scanKey ? (scansByKey[scanKey] ?? null) : null
  const firstScanPending = useQuietPortScan(isVisible && scanKey ? runtimeTarget : null)

  const toggleSection = useCallback((sectionId: string) => {
    setCollapsedSections((current) => ({ ...current, [sectionId]: !current[sectionId] }))
  }, [])

  const handleStopPort = useCallback(
    async (port: WorkspacePort) => {
      if (!activeRepoId || !port.pid) {
        return
      }
      const result = await killWorkspacePortForTarget(runtimeTarget, {
        repoId: activeRepoId,
        pid: port.pid,
        port: port.port
      })
      if (!result.ok) {
        toast.error(result.reason)
        return
      }
      toast.success(
        translate(
          'auto.components.right.sidebar.PortsPanel.97b562d21d',
          'Stopped process on :{{value0}}',
          { value0: port.port }
        )
      )
      const refreshKey = scanKey
      if (refreshKey) {
        setRefreshBusy((current) => adjustPortRefreshBusy(current, refreshKey, 1))
      }
      const refreshResult = await refreshWorkspacePortScanAfterStop({
        runtimeTarget,
        replaceWorkspacePortScans,
        getWorkspacePortScansByKey: () => useAppStore.getState().workspacePortScansByKey,
        setWorkspacePortScanRefreshing
      }).finally(() => {
        if (refreshKey) {
          setRefreshBusy((current) => adjustPortRefreshBusy(current, refreshKey, -1))
        }
      })
      if (!refreshResult.ok) {
        toast.error(
          translate(
            'auto.components.right.sidebar.PortsPanel.a00f3a2840',
            'Failed to refresh ports'
          ),
          {
            description: refreshResult.reason
          }
        )
      }
    },
    [
      activeRepoId,
      runtimeTarget,
      scanKey,
      replaceWorkspacePortScans,
      setWorkspacePortScanRefreshing
    ]
  )

  const handleOpenPortInBrowser = useCallback(
    async (port: WorkspacePort, event?: React.MouseEvent<HTMLButtonElement>) => {
      const result = await openWorkspacePortInBrowser({
        port,
        runtimeTarget,
        createBrowserTab,
        setRemoteBrowserPageHandle,
        openInOrcaBrowser: resolvePortOpenInOrcaBrowser({
          settings: useAppStore.getState().settings,
          event,
          isMac: navigator.userAgent.includes('Mac')
        }),
        localhostLabelRoute: resolveLocalhostLabelRouteForPort(useAppStore.getState(), port)
      })
      if (!result.ok) {
        toast.error(
          translate(
            'auto.components.right.sidebar.PortsPanel.98e9a414f8',
            'Failed to open browser'
          ),
          { description: result.reason }
        )
      }
    },
    [createBrowserTab, runtimeTarget, setRemoteBrowserPageHandle]
  )

  const handleForwardPort = useCallback(
    (port: WorkspacePort) => {
      if (!forwardOwner) {
        return
      }
      setForwardDialog({
        mode: 'add',
        owner: forwardOwner,
        defaults: {
          remotePort: port.port,
          remoteHost: portForwardRemoteHost(port.connectHost),
          label: port.processName
        }
      })
    },
    [forwardOwner]
  )
  const isPortForwarded = useCallback(
    (port: WorkspacePort) => forwardedKeys.has(portForwardKey(port.connectHost, port.port)),
    [forwardedKeys]
  )
  const onForwardPort = canForward ? handleForwardPort : undefined

  const { activePorts, otherWorkspacePorts, externalPorts } = useMemo(
    () => getLocalWorkspacePortSections(displayScan, activeRepoId, activeWorktree?.id),
    [activeRepoId, activeWorktree?.id, displayScan]
  )

  const showPortSections = shouldShowLocalWorkspacePortSections(displayScan, {
    activePorts,
    otherWorkspacePorts,
    externalPorts
  })

  if (!activeRepoId) {
    return (
      <div className="flex flex-col items-center justify-center h-full px-4 text-center text-muted-foreground">
        <Server size={32} className="mb-3 opacity-50" />
        <p className="text-sm">
          {t('auto.components.right.sidebar.PortsPanel.c1b115c375', 'No workspace selected')}
        </p>
      </div>
    )
  }

  return (
    <div className="flex flex-col h-full overflow-y-auto scrollbar-sleek">
      <div className="flex items-center justify-between px-3 py-2 border-b border-border">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          {t('auto.components.right.sidebar.PortsPanel.6bc058dbe1', 'Ports')}
        </span>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="text-muted-foreground hover:text-foreground"
              onClick={refresh}
              disabled={refreshing || !scanKey}
              aria-label={t('auto.components.right.sidebar.PortsPanel.7822e3edc6', 'Refresh Ports')}
            >
              <RefreshCw size={14} className={cn(refreshing && 'animate-spin')} />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {t('auto.components.right.sidebar.PortsPanel.7822e3edc6', 'Refresh Ports')}
          </TooltipContent>
        </Tooltip>
      </div>

      {forwardEnvironmentId && showForwarded && (
        <RelayedForwardsHostNote environmentId={forwardEnvironmentId} />
      )}
      {forwardOwner && showForwarded && (
        <SshForwardedPortsSection
          owner={forwardOwner}
          pairedPorts={
            forwardOwner.kind === 'runtime' && !displayScan?.unavailableReason
              ? displayScan?.ports
              : undefined
          }
          canAdd={canForward}
          onOpenDialog={setForwardDialog}
        />
      )}

      {displayScan?.unavailableReason && (
        <PortScanUnavailableNote
          subject={displayScan.platform}
          reason={displayScan.unavailableReason}
        />
      )}

      {showPortSections && (
        <>
          <LocalPortSection
            id="active"
            title={t('auto.components.right.sidebar.PortsPanel.935dda7718', 'Active Workspace')}
            ports={activePorts}
            emptyText={
              (refreshing || firstScanPending) && !displayScan
                ? t('auto.components.right.sidebar.PortsPanel.0d63d94db3', 'Scanning...')
                : t('auto.components.right.sidebar.PortsPanel.38b16cfbef', 'No ports detected')
            }
            collapsed={collapsedSections.active ?? false}
            onToggle={() => toggleSection('active')}
            onStopPort={(port) => void handleStopPort(port)}
            onShowDetails={setDetailsPort}
            onOpenInBrowser={handleOpenPortInBrowser}
            onForwardPort={onForwardPort}
            isPortForwarded={isPortForwarded}
          />
          <LocalPortSection
            id="other"
            title={t('auto.components.right.sidebar.PortsPanel.4db4b5e435', 'Other Workspaces')}
            ports={otherWorkspacePorts}
            collapsed={collapsedSections.other ?? false}
            onToggle={() => toggleSection('other')}
            onStopPort={(port) => void handleStopPort(port)}
            onShowDetails={setDetailsPort}
            onOpenInBrowser={handleOpenPortInBrowser}
            onForwardPort={onForwardPort}
            isPortForwarded={isPortForwarded}
          />
          <LocalPortSection
            id="external"
            title={t('auto.components.right.sidebar.PortsPanel.d32820d3e2', 'External')}
            ports={externalPorts}
            collapsed={collapsedSections.external ?? false}
            onToggle={() => toggleSection('external')}
            onStopPort={(port) => void handleStopPort(port)}
            onShowDetails={setDetailsPort}
            onOpenInBrowser={handleOpenPortInBrowser}
            onForwardPort={onForwardPort}
            isPortForwarded={isPortForwarded}
          />
        </>
      )}

      {!displayScan?.unavailableReason &&
        displayScan &&
        activePorts.length === 0 &&
        otherWorkspacePorts.length === 0 &&
        externalPorts.length === 0 && (
          <div className="flex flex-col items-center justify-center flex-1 px-4 text-center text-muted-foreground">
            <Server size={32} className="mb-3 opacity-50" />
            <p className="text-sm">
              {t('auto.components.right.sidebar.PortsPanel.a2a9fc6899', 'No local ports detected')}
            </p>
          </div>
        )}

      <LocalPortDetailsDialog port={detailsPort} onClose={() => setDetailsPort(null)} />
      {/* Stays mounted across workspace switches; the open dialog keeps its pinned target. */}
      <SshPortForwardDialog
        state={forwardDialog}
        onClose={() => setForwardDialog({ mode: 'closed' })}
      />
    </div>
  )
}
