import { translate } from '@/i18n/i18n'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { WorkspacePortScanResult } from '../../../../shared/workspace/ports/workspace-ports'
import { errorMessage } from '../../../../shared/errors/error-message'
import type { AppState } from '@/store/types'
import {
  startWorkspacePortScan,
  type WorkspacePortScanRequest
} from './workspace-port-scan-requests'

/** Projection key for the merged multi-host view; never a per-host scan key. */
export const WORKSPACE_PORT_ALL_HOSTS_SCAN_KEY = 'all-hosts:all'

export type WorkspacePortScanPublisher = {
  replaceWorkspacePortScans: AppState['replaceWorkspacePortScans']
  getWorkspacePortScansByKey: () => Record<string, WorkspacePortScanResult>
}

export function makeUnavailableScan(reason: string): WorkspacePortScanResult {
  return {
    platform: 'unknown',
    scannedAt: Date.now(),
    ports: [],
    unavailableReason: reason,
    requestFailed: true
  }
}

export function mergeWorkspacePortScans(
  scansByKey: Record<string, WorkspacePortScanResult>
): WorkspacePortScanResult | null {
  const entries = Object.entries(scansByKey)
    .filter(([, scan]) => scan)
    .sort(([a], [b]) => a.localeCompare(b))
  if (entries.length === 0) {
    return null
  }
  if (entries.length === 1) {
    return entries[0][1]
  }
  const ports = entries.flatMap(([key, scan]) =>
    scan.ports.map((port) => ({
      ...port,
      // Simple scanner IDs (tcp:3000) collide across hosts; qualify aggregate row keys.
      id: `${key}:${port.id}`
    }))
  )
  const unavailable = entries
    .map(([key, scan]) => (scan.unavailableReason ? `${key}: ${scan.unavailableReason}` : null))
    .filter((entry): entry is string => entry !== null)
  return {
    platform: 'unknown',
    scannedAt: Math.max(...entries.map(([, scan]) => scan.scannedAt)),
    ports,
    ...(unavailable.length === entries.length && unavailable.length > 0
      ? { unavailableReason: unavailable.join('; ') }
      : {})
  }
}

/** Atomically publish host scan plus aggregate so hosts cannot overwrite each other or notify twice. Keep synthetic aggregate keys out of the per-host map or later merges duplicate rows. */
export function publishWorkspacePortScanForHost(
  args: WorkspacePortScanPublisher & {
    request: WorkspacePortScanRequest
    scan: WorkspacePortScanResult
  }
): void {
  if (!args.request.claimPublication()) {
    return
  }
  const published = args.getWorkspacePortScansByKey()
  const previous = published[args.request.key]
  const scan =
    args.scan.unavailableReason && previous
      ? { ...args.scan, platform: previous.platform, ports: previous.ports }
      : args.scan
  const scansByKey = { ...published, [args.request.key]: scan }
  const merged = mergeWorkspacePortScans(scansByKey)
  args.replaceWorkspacePortScans(scansByKey, {
    key: Object.keys(scansByKey).length > 1 ? WORKSPACE_PORT_ALL_HOSTS_SCAN_KEY : args.request.key,
    result: merged ?? scan
  })
}

/** A failed scan keeps the host's last-good ports and records the failure. */
export async function refreshWorkspacePortScanForTarget(
  args: WorkspacePortScanPublisher & {
    runtimeTarget: RuntimeClientTarget
    mode?: 'manual' | 'visible'
    signal?: AbortSignal
    fresh?: boolean
    onError?: (reason: string) => void
  }
): Promise<void> {
  const request = startWorkspacePortScan(args.runtimeTarget, { mode: args.mode, fresh: args.fresh })
  if (!request) {
    return
  }
  let scan: WorkspacePortScanResult
  try {
    scan = await request.result
  } catch (error) {
    if (args.signal?.aborted || !request.isCurrent()) {
      return
    }
    const message = errorMessage(error)
    const unavailableReason =
      message ||
      translate(
        'auto.components.right.sidebar.PortsPanel.740aca88ab',
        'Workspace port scan failed.'
      )
    if (args.onError) {
      args.onError(unavailableReason)
      return
    }
    scan = makeUnavailableScan(unavailableReason)
  }
  if (!args.signal?.aborted) {
    publishWorkspacePortScanForHost({ ...args, request, scan })
  }
}
