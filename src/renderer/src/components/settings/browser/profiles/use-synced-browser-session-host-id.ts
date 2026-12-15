import { useEffect, useState } from 'react'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import type { SettingsHostScope } from '../../host-scope/settings-host-scope'
import {
  resolveAvailableBrowserSessionHostId,
  type BrowserSessionHostOption
} from './browser-session-host-selection'

/** Syncs the Browser pane's session host with the Settings Host picker while preserving inline SSH host picks. */
export function useSyncedBrowserSessionHostId(args: {
  hostScope?: SettingsHostScope
  catalogHydrated: boolean
  fallbackHostId: ExecutionHostId
  browserSessionHostIdOverride: ExecutionHostId | null
  browserSessionHostOptions: readonly BrowserSessionHostOption[]
  setBrowserSessionHostId: (hostId: ExecutionHostId) => Promise<void> | void
}): ExecutionHostId {
  const {
    hostScope,
    catalogHydrated,
    fallbackHostId,
    browserSessionHostIdOverride,
    browserSessionHostOptions,
    setBrowserSessionHostId
  } = args
  const hostUnavailable = Boolean(hostScope && !hostScope.available)
  const scopedHostId =
    hostScope && hostScope.available ? getRuntimeTargetHostId(hostScope.target) : null
  const scopedHostAvailable =
    scopedHostId !== null && browserSessionHostOptions.some((option) => option.id === scopedHostId)
  // Start unsynced so initial mount with a remote hostScope syncs Zustand before profile reads/writes.
  const [lastSyncedScopeHostId, setLastSyncedScopeHostId] = useState<ExecutionHostId | null>(null)
  const awaitingScopeSync = scopedHostId !== null && scopedHostId !== lastSyncedScopeHostId
  const effectiveDefaultHostId = scopedHostId ?? fallbackHostId
  const selectedBrowserSessionHostId = awaitingScopeSync
    ? scopedHostAvailable
      ? scopedHostId
      : scopedHostId === LOCAL_EXECUTION_HOST_ID
        ? LOCAL_EXECUTION_HOST_ID
        : resolveAvailableBrowserSessionHostId(
            browserSessionHostOptions,
            scopedHostId,
            effectiveDefaultHostId
          )
    : resolveAvailableBrowserSessionHostId(
        browserSessionHostOptions,
        browserSessionHostIdOverride,
        effectiveDefaultHostId
      )

  useEffect(() => {
    if (hostUnavailable) {
      return
    }
    if (scopedHostId !== null && scopedHostId !== lastSyncedScopeHostId) {
      // Wait for runtime catalog hydration before concluding a remote scoped host is absent.
      if (!scopedHostAvailable && !catalogHydrated && scopedHostId !== LOCAL_EXECUTION_HOST_ID) {
        return
      }
      setLastSyncedScopeHostId(scopedHostId)
      const resolved = resolveAvailableBrowserSessionHostId(
        browserSessionHostOptions,
        scopedHostId,
        scopedHostId
      )
      if (browserSessionHostIdOverride !== resolved) {
        void setBrowserSessionHostId(resolved)
      }
      return
    }
    if (!catalogHydrated) {
      return
    }
    const requestedHostId = browserSessionHostIdOverride ?? effectiveDefaultHostId
    if (selectedBrowserSessionHostId !== requestedHostId) {
      void setBrowserSessionHostId(selectedBrowserSessionHostId)
    }
  }, [
    browserSessionHostIdOverride,
    browserSessionHostOptions,
    catalogHydrated,
    effectiveDefaultHostId,
    hostUnavailable,
    lastSyncedScopeHostId,
    scopedHostAvailable,
    scopedHostId,
    selectedBrowserSessionHostId,
    setBrowserSessionHostId
  ])

  return selectedBrowserSessionHostId
}
