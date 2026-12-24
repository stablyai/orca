import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { RefreshCw, Server } from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/class-names'
import { useMountedRef } from '@/hooks/useMountedRef'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import {
  killWorkspacePortOnExecutionHost,
  scanWorkspacePortsOnExecutionHost,
  type HostScopedPortHost
} from '@/lib/workspace-ports/workspace-port-scan-client'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type {
  WorkspacePort,
  WorkspacePortHostScanResult
} from '../../../../../shared/workspace/ports/workspace-ports'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { errorMessage } from '../../../../../shared/errors/error-message'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { LocalPortSection } from './local-port-section'
import { LocalPortDetailsDialog } from './local-port-details-dialog'
import { PortScanUnavailableNote } from './port-scan-unavailable-note'

const HOST_SCOPED_PORT_SCAN_INTERVAL_MS = 30_000

export function hostScopedPortHostKey(host: HostScopedPortHost): string {
  return JSON.stringify([host.route.target, host.executionHostId, host.worktreeId])
}

/** Scan/stop SSH ports through their owner; opening URLs here would reach the client instead of that host. */
export function HostScopedPortsPanel({
  host,
  isVisible
}: {
  /** Must keep its identity while the host is unchanged; each new identity starts a scan. */
  host: HostScopedPortHost
  isVisible: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const mountedRef = useMountedRef()
  const refreshRequestIdRef = useRef(0)
  const hostKey = hostScopedPortHostKey(host)
  // Key scan results so a late response cannot appear under a newly selected host.
  const [scanned, setScanned] = useState<{ key: string; scan: WorkspacePortHostScanResult } | null>(
    null
  )
  const [refreshingRequest, setRefreshingRequest] = useState<{
    key: string
    requestId: number
  } | null>(null)
  const [collapsed, setCollapsed] = useState(false)
  const [detailsState, setDetailsState] = useState<{
    key: string
    port: WorkspacePort
  } | null>(null)
  const scan = scanned?.key === hostKey ? scanned.scan : null
  const refreshing = refreshingRequest?.key === hostKey
  const detailsPort = detailsState?.key === hostKey ? detailsState.port : null
  const showDetails = useCallback(
    (port: WorkspacePort) => setDetailsState({ key: hostKey, port }),
    [hostKey]
  )
  const closeDetails = useCallback(() => setDetailsState(null), [])

  const refresh = useCallback(async () => {
    const requestId = ++refreshRequestIdRef.current
    const requestedHostKey = hostKey
    setRefreshingRequest({ key: requestedHostKey, requestId })
    try {
      const next = await scanWorkspacePortsOnExecutionHost(host)
      if (mountedRef.current && refreshRequestIdRef.current === requestId) {
        setScanned({ key: requestedHostKey, scan: next })
      }
    } catch (error) {
      if (mountedRef.current && refreshRequestIdRef.current === requestId) {
        const message = errorMessage(error)
        setScanned({
          key: requestedHostKey,
          scan: {
            executionHostId: host.executionHostId,
            platform: 'unknown',
            scannedAt: Date.now(),
            ports: [],
            unavailableReason:
              message ||
              translate(
                'auto.components.right.sidebar.PortsPanel.740aca88ab',
                'Workspace port scan failed.'
              )
          }
        })
      }
    } finally {
      if (mountedRef.current) {
        setRefreshingRequest((current) => (current?.requestId === requestId ? null : current))
      }
    }
  }, [host, hostKey, mountedRef])

  useEffect(() => {
    if (!isVisible) {
      return
    }
    return installWindowVisibilityInterval({
      run: () => void refresh(),
      slowWhileUnfocused: true,
      intervalMs: HOST_SCOPED_PORT_SCAN_INTERVAL_MS
    })
  }, [isVisible, refresh])

  const handleStopPort = useCallback(
    async (port: WorkspacePort) => {
      if (!scan || !port.pid) {
        return
      }
      const result = await killWorkspacePortOnExecutionHost(host, {
        scannedHostId: scan.executionHostId,
        pid: port.pid,
        port: port.port
      }).catch((error: unknown) => ({
        ok: false as const,
        reason: errorMessage(error)
      }))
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
      void refresh()
    },
    [host, refresh, scan]
  )

  const ports = useMemo(() => scan?.ports ?? [], [scan])
  const parsedHost = parseExecutionHostId(host.executionHostId)
  const hostLabel = parsedHost?.kind === 'ssh' ? parsedHost.targetId : host.executionHostId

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
              onClick={() => void refresh()}
              disabled={refreshing}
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

      {scan?.unavailableReason ? (
        <PortScanUnavailableNote subject={hostLabel} reason={scan.unavailableReason} />
      ) : scan && ports.length === 0 ? (
        <div className="flex flex-col items-center justify-center flex-1 px-4 text-center text-muted-foreground">
          <Server size={32} className="mb-3 opacity-50" />
          <p className="text-sm">
            {t('auto.components.right.sidebar.PortsPanel.38b16cfbef', 'No ports detected')}
          </p>
        </div>
      ) : (
        <LocalPortSection
          id="detected"
          title={t('auto.components.right.sidebar.PortsPanel.36b1b2984a', 'Detected')}
          ports={ports}
          emptyText={
            scan
              ? undefined
              : t('auto.components.right.sidebar.PortsPanel.0d63d94db3', 'Scanning...')
          }
          collapsed={collapsed}
          onToggle={() => setCollapsed((value) => !value)}
          onStopPort={(port) => void handleStopPort(port)}
          onShowDetails={showDetails}
        />
      )}

      <LocalPortDetailsDialog port={detailsPort} onClose={closeDetails} />
    </div>
  )
}
