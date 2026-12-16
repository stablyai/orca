import { useEffect, useState } from 'react'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { getExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import {
  getWorkspacePortScanTargets,
  workspacePortScanKeyForTarget
} from './workspace-port-scan-requests'
import {
  WORKSPACE_PORT_ALL_HOSTS_SCAN_KEY,
  refreshWorkspacePortScanForTarget
} from './workspace-port-scan-refresh'

// The sidebar and status popover can both be watching the same host.
const visibleScans = new Map<string, number>()

export function isPortScanVisible(key: string): boolean {
  return visibleScans.has(key) || visibleScans.has(WORKSPACE_PORT_ALL_HOSTS_SCAN_KEY)
}

type ScanScope = RuntimeClientTarget | 'all'

async function refreshOnOpen(scope: ScanScope, signal: AbortSignal): Promise<void> {
  const publisher = {
    signal,
    replaceWorkspacePortScans: appStoreActions.replaceWorkspacePortScans,
    getWorkspacePortScansByKey: () => useAppStore.getState().workspacePortScansByKey
  }
  if (scope !== 'all') {
    return refreshWorkspacePortScanForTarget({ ...publisher, runtimeTarget: scope })
  }
  const state = useAppStore.getState()
  const activeHost = getExecutionHostIdForWorktree(state, state.activeWorktreeId)
  await Promise.all(
    getWorkspacePortScanTargets().map((runtimeTarget) =>
      refreshWorkspacePortScanForTarget({
        ...publisher,
        runtimeTarget,
        // Only the active endpoint may wake a sleeping runtime.
        mode: getRuntimeTargetHostId(runtimeTarget) === activeHost ? 'manual' : 'visible'
      })
    )
  )
}

/** Scan on open, then let the shared poller keep the visible hosts fresh. */
export function useQuietPortScan(scope: ScanScope | null): boolean {
  const [pending, setPending] = useState(false)
  useEffect(() => {
    if (!scope) {
      return
    }
    const key =
      scope === 'all' ? WORKSPACE_PORT_ALL_HOSTS_SCAN_KEY : workspacePortScanKeyForTarget(scope)
    visibleScans.set(key, (visibleScans.get(key) ?? 0) + 1)
    const controller = new AbortController()
    setPending(true)
    void refreshOnOpen(scope, controller.signal).finally(() => {
      if (!controller.signal.aborted) {
        setPending(false)
      }
    })
    return () => {
      controller.abort()
      const remaining = (visibleScans.get(key) ?? 0) - 1
      if (remaining > 0) {
        visibleScans.set(key, remaining)
      } else {
        visibleScans.delete(key)
      }
    }
  }, [scope])
  return scope !== null && pending
}
