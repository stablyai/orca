import { getCachedHasAnyWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { useEffect, useRef, useState } from 'react'
import { isFollowableRelayedWslHost } from '../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import type { RelayedWslHostView } from '../../../../shared/remote-runtime/relay/relayed-wsl-host-view'
import { isWindowVisible } from '@/lib/window-activity/window-visibility-interval'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { getExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import {
  getWorkspacePortScanTargets,
  hasFreshWorkspacePortScan,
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

type ScanScope = RuntimeClientTarget | 'all' | 'tooltip'

async function refreshOnOpen(scope: ScanScope, signal: AbortSignal): Promise<void> {
  const publisher = {
    signal,
    replaceWorkspacePortScans: appStoreActions.replaceWorkspacePortScans,
    getWorkspacePortScansByKey: () => useAppStore.getState().workspacePortScansByKey
  }
  const state = useAppStore.getState()
  // Without a workspace there is no periodic poll to discover silent external listeners.
  const polling =
    selectFolderWorkspaces(state).length > 0 ||
    getCachedHasAnyWorktrees(selectWorktreesByRepo(state))
  const needsScan = (target: RuntimeClientTarget): boolean => {
    const key = workspacePortScanKeyForTarget(target)
    return !polling || !hasFreshWorkspacePortScan(key, state.workspacePortScansByKey[key])
  }
  if (typeof scope !== 'string') {
    if (!needsScan(scope)) {
      return
    }
    return refreshWorkspacePortScanForTarget({ ...publisher, runtimeTarget: scope })
  }
  const activeHost =
    scope === 'all' ? getExecutionHostIdForWorktree(state, state.activeWorktreeId) : null
  // Skipped polls retain external listeners but never workspace rows.
  const targets = getWorkspacePortScanTargets().filter((target) => {
    const scan = state.workspacePortScansByKey[workspacePortScanKeyForTarget(target)]
    return (
      needsScan(target) &&
      (scope !== 'tooltip' || !scan?.ports.some((port) => port.kind === 'workspace'))
    )
  })
  await Promise.all(
    targets.map((runtimeTarget) =>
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
      typeof scope === 'string'
        ? WORKSPACE_PORT_ALL_HOSTS_SCAN_KEY
        : workspacePortScanKeyForTarget(scope)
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

// Without workspaces, an open popover follows additions and reawakened relays without an idle poller.
export function useVisiblePortScanAdditions(
  enabled: boolean,
  targets: readonly RuntimeClientTarget[],
  relayedHosts: ReadonlyMap<string, RelayedWslHostView>,
  refresh: (options: {
    force: true
    targets: RuntimeClientTarget[]
    pendingRelayKeys: Set<string>
  }) => Promise<void>
): void {
  const waitingRelays = useRef(new Set<string>())
  useEffect(() => {
    if (!enabled) {
      waitingRelays.current.clear()
      return
    }
    const waiting = new Set<string>()
    const followable = targets.filter((target) => {
      const relay = target.kind === 'environment' && relayedHosts.get(target.environmentId)
      if (!relay) {
        return true
      }
      const ready = isFollowableRelayedWslHost(relay)
      const key = workspacePortScanKeyForTarget(target)
      if (!ready || waitingRelays.current.has(key)) {
        waiting.add(key)
      }
      return ready
    })
    waitingRelays.current = waiting
    const refreshVisible = (): void => {
      const scans = useAppStore.getState().workspacePortScansByKey
      const additions = followable.filter((target) => {
        const key = workspacePortScanKeyForTarget(target)
        return (waiting.has(key) || !scans[key]) && isPortScanVisible(key)
      })
      if (additions.length) {
        // A host change can discard this batch. Carry each recovery forward until it publishes.
        void refresh({ force: true, targets: additions, pendingRelayKeys: waiting })
      }
    }
    if (isWindowVisible()) {
      refreshVisible()
      return
    }
    document.addEventListener('visibilitychange', refreshVisible, { once: true })
    return () => document.removeEventListener('visibilitychange', refreshVisible)
  }, [enabled, targets, relayedHosts, refresh])
}
