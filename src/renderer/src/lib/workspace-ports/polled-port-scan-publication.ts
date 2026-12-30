import type { WorkspacePortScanResult } from '#shared/workspace/ports/workspace-ports'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import {
  reconcileTransientPortScanFailures,
  type KeyedPortScan,
  type PortScanDebounceState
} from './workspace-port-scan-debounce'
import {
  mergeWorkspacePortScans,
  WORKSPACE_PORT_ALL_HOSTS_SCAN_KEY
} from './workspace-port-scan-refresh'
import {
  getWorkspacePortScanTargets,
  workspacePortScanKeyForTarget
} from './workspace-port-scan-requests'

type ScansByKey = Record<string, WorkspacePortScanResult>

// Why: keep live ports through one dropped SSH/IPC scan while reachable empty scans clear now.
const WORKSPACE_PORT_SCAN_FAILURE_THRESHOLD = 2

/** Publishes one poll's replies together; returns each host's result, which after a brief failure is its last good scan. */
export function publishPolledPortScans(
  replies: KeyedPortScan[],
  debounceState: PortScanDebounceState
): KeyedPortScan[] {
  if (replies.length === 0) {
    return []
  }
  const targetKeys = new Set(getWorkspacePortScanTargets().map(workspacePortScanKeyForTarget))
  const published = useAppStore.getState().workspacePortScansByKey
  const reconciled = reconcileTransientPortScanFailures(
    replies,
    published,
    debounceState,
    WORKSPACE_PORT_SCAN_FAILURE_THRESHOLD,
    targetKeys
  )
  const kept = scansOfTargets(published, targetKeys)
  const changed = kept !== published || reconciled.some(({ key, result }) => kept[key] !== result)
  const scans = changed
    ? { ...kept, ...Object.fromEntries(reconciled.map(({ key, result }) => [key, result])) }
    : published
  const projectionKey = targetKeys.size > 1 ? WORKSPACE_PORT_ALL_HOSTS_SCAN_KEY : replies[0].key
  if (changed || useAppStore.getState().workspacePortScan?.key !== projectionKey) {
    // Publish once per poll so large host sets cannot notify every subscriber once per host.
    appStoreActions.replaceWorkspacePortScans(scans, projectScans(scans, projectionKey))
  }
  return reconciled
}

/** Drops departed hosts and rebuilds the merged view at once; the others keep their ports until their next scan. */
export function retainPortScansForTargets(
  targetKeys: ReadonlySet<string>,
  { dropWorkspacePorts }: { dropWorkspacePorts: boolean }
): void {
  const published = useAppStore.getState().workspacePortScansByKey
  const kept = scansOfTargets(published, targetKeys)
  const scans = dropWorkspacePorts ? withoutWorkspacePorts(kept) : kept
  const projection = projectScans(
    scans,
    targetKeys.size > 1 ? WORKSPACE_PORT_ALL_HOSTS_SCAN_KEY : Object.keys(scans)[0]
  )
  if (scans === published) {
    appStoreActions.setWorkspacePortScanProjection(projection)
  } else {
    appStoreActions.replaceWorkspacePortScans(scans, projection)
  }
}

/** Returns the same record when no host has left. */
function scansOfTargets(scans: ScansByKey, targetKeys: ReadonlySet<string>): ScansByKey {
  const entries = Object.entries(scans)
  const kept = entries.filter(([key]) => targetKeys.has(key))
  return kept.length === entries.length ? scans : Object.fromEntries(kept)
}

function withoutWorkspacePorts(scans: ScansByKey): ScansByKey {
  return Object.fromEntries(
    Object.entries(scans).map(([key, scan]) => [
      key,
      { ...scan, ports: scan.ports.filter((port) => port.kind !== 'workspace') }
    ])
  )
}

function projectScans(
  scans: ScansByKey,
  key: string | undefined
): { key: string; result: WorkspacePortScanResult } | null {
  const result = mergeWorkspacePortScans(scans)
  return result && key ? { key, result } : null
}
