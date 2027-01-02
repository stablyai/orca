import { useCallback, useEffect, useRef, useState } from 'react'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import {
  scanWorkspacePortsOnExecutionHost,
  type HostScopedPortHost
} from '@/lib/workspace-ports/workspace-port-scan-client'
import type { WorkspacePortHostScanResult } from '#shared/workspace/ports/workspace-ports'
import { errorMessage } from '#shared/errors/error-message'
import { translate } from '@/i18n/i18n'

const HOST_SCOPED_PORT_SCAN_INTERVAL_MS = 30_000

/** Scans a host's ports when the panel opens, on a timer while it shows, and on request; the newest scan wins. */
export function useHostPortScan(
  host: HostScopedPortHost,
  isVisible: boolean
): {
  /** Null until the first scan has answered. */
  scan: WorkspacePortHostScanResult | null
  refreshing: boolean
  refresh: (options?: { background?: boolean }) => Promise<void>
} {
  const [scan, setScan] = useState<WorkspacePortHostScanResult | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const latestRequestRef = useRef(0)
  const askedRequestRef = useRef<number | null>(null)

  const refresh = useCallback(
    async (options: { background?: boolean } = {}) => {
      // The timer must not replace a scan the user asked for, which may still be starting the host.
      if (options.background && askedRequestRef.current !== null) {
        return
      }
      const request = ++latestRequestRef.current
      if (!options.background) {
        askedRequestRef.current = request
      }
      setRefreshing(true)
      let next: WorkspacePortHostScanResult
      try {
        next = await scanWorkspacePortsOnExecutionHost(host, options)
      } catch (error) {
        const message = errorMessage(error)
        next = {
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
      }
      if (askedRequestRef.current === request) {
        askedRequestRef.current = null
      }
      if (latestRequestRef.current === request) {
        setScan(next)
        setRefreshing(false)
      }
    },
    [host]
  )

  useEffect(() => {
    if (!isVisible) {
      return
    }
    return installWindowVisibilityInterval({
      // A panel left open is no use of an idle WSL host.
      run: () => void refresh({ background: true }),
      // Opening it is, and may start the host.
      runOnVisible: () => void refresh(),
      slowWhileUnfocused: true,
      intervalMs: HOST_SCOPED_PORT_SCAN_INTERVAL_MS
    })
  }, [isVisible, refresh])

  return { scan, refreshing, refresh }
}
