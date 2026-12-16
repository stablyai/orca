import { useEffect, useState } from 'react'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { workspacePortScanKeyForTarget } from './workspace-port-actions'
import { refreshWorkspacePortScanForTarget } from './workspace-port-scan-refresh'

// The sidebar and status popover can both be watching the same host.
const visibleScans = new Map<string, number>()

export function isPortScanVisible(key: string): boolean {
  return visibleScans.has(key)
}

/** Scan on open, then let the shared poller keep the visible host fresh. */
export function useQuietPortScan(runtimeTarget: RuntimeClientTarget | null): boolean {
  const [pending, setPending] = useState(false)
  useEffect(() => {
    if (!runtimeTarget) {
      return
    }
    const key = workspacePortScanKeyForTarget(runtimeTarget)
    visibleScans.set(key, (visibleScans.get(key) ?? 0) + 1)
    let disposed = false
    setPending(true)
    void refreshWorkspacePortScanForTarget({
      runtimeTarget,
      replaceWorkspacePortScans: appStoreActions.replaceWorkspacePortScans,
      getWorkspacePortScansByKey: () => useAppStore.getState().workspacePortScansByKey
    }).finally(() => {
      if (!disposed) {
        setPending(false)
      }
    })
    return () => {
      disposed = true
      const remaining = (visibleScans.get(key) ?? 0) - 1
      if (remaining > 0) {
        visibleScans.set(key, remaining)
      } else {
        visibleScans.delete(key)
      }
    }
  }, [runtimeTarget])
  return runtimeTarget !== null && pending
}
