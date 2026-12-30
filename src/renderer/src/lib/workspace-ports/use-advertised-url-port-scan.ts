import { useEffect } from 'react'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { isWindowVisible } from '@/lib/window-activity/window-visibility-interval'
import { useAppStore } from '@/store/index'
import {
  hasFreshWorkspacePortScan,
  workspacePortScanKeyForTarget
} from './workspace-port-scan-requests'

const WORKSPACE_PORT_ADVERTISED_URL_SETTLE_MS = 1_000
// Why: advertised-URL events come from this app's own processes, whatever server is the default.
const LOCAL_TARGET: RuntimeClientTarget = { kind: 'local' }
const LOCAL_ACTIVATION = {
  force: true,
  activationKeys: new Set([workspacePortScanKeyForTarget(LOCAL_TARGET)]),
  targets: [LOCAL_TARGET]
}

/** Scans this machine when its first terminal starts or one prints a server URL; a URL gets one more scan once output settles. */
export function useAdvertisedUrlPortScan(
  enabled: boolean,
  hasWorkspaces: boolean,
  refresh: (options: {
    force: boolean
    activationKeys?: ReadonlySet<string>
    targets: readonly RuntimeClientTarget[]
  }) => Promise<void>
): void {
  useEffect(() => {
    if (!enabled) {
      return
    }

    let burstRefresh: Promise<void> | null = null
    let eventSequence = 0
    let disposed = false
    let retryTimer: ReturnType<typeof setTimeout> | null = null
    const clearRetryTimer = (): void => {
      if (!retryTimer) {
        return
      }
      clearTimeout(retryTimer)
      retryTimer = null
    }

    const unsubscribe = window.api.workspacePorts.onAdvertisedUrlChanged((event) => {
      const activation = 'kind' in event
      if (!hasWorkspaces || (activation && burstRefresh)) {
        return
      }
      if (activation) {
        const key = workspacePortScanKeyForTarget(LOCAL_TARGET)
        if (hasFreshWorkspacePortScan(key, useAppStore.getState().workspacePortScansByKey[key])) {
          return
        }
      }
      eventSequence += 1
      const sequence = eventSequence
      clearRetryTimer()
      if (!isWindowVisible()) {
        burstRefresh = null
        return
      }
      // Binding the first PTY replays its buffered banners. They share one leading scan.
      if (burstRefresh == null) {
        burstRefresh = refresh(LOCAL_ACTIVATION)
      }
      void burstRefresh.finally(() => {
        if (disposed || sequence !== eventSequence) {
          return
        }
        if (activation || !isWindowVisible()) {
          burstRefresh = null
          return
        }
        // URL output can precede lsof/netstat visibility; one settled rescan catches that startup race.
        retryTimer = setTimeout(() => {
          retryTimer = null
          burstRefresh = null
          if (disposed || sequence !== eventSequence || !isWindowVisible()) {
            return
          }
          void refresh({ force: true, targets: [LOCAL_TARGET] })
        }, WORKSPACE_PORT_ADVERTISED_URL_SETTLE_MS)
      })
    })

    return () => {
      disposed = true
      clearRetryTimer()
      unsubscribe()
    }
  }, [enabled, hasWorkspaces, refresh])
}
