import { useEffect } from 'react'
import { loadChunkWithRetry } from '@/app-shell/startup/lazy-with-retry'
import type * as AppLifetimeIpcBridgeModule from './ipc-events/app-lifetime-ipc-bridge'

type AppLifetimeIpcBridge = typeof AppLifetimeIpcBridgeModule

let loadedBridge: AppLifetimeIpcBridge | null = null
let pendingBridge: Promise<AppLifetimeIpcBridge> | null = null

function loadAppLifetimeIpcBridge(): Promise<AppLifetimeIpcBridge> {
  pendingBridge ??= loadChunkWithRetry(() => import('./ipc-events/app-lifetime-ipc-bridge'), {
    reloadKey: 'app-lifetime-ipc-bridge'
  }).then(
    (module) => (loadedBridge = module),
    (error: unknown) => {
      pendingBridge = null
      throw error
    }
  )
  return pendingBridge
}

// Fetch while App renders: the bridge stays off the boot graph yet is usually resolved by the first effect.
void loadAppLifetimeIpcBridge().catch(() => {})

export function useIpcEvents(): void {
  useEffect(() => {
    let disposed = false
    let uninstall: (() => void) | null = null
    const install = (bridge: AppLifetimeIpcBridge): void => {
      if (!disposed) {
        uninstall = bridge.installAppLifetimeIpcEvents()
      }
    }
    if (loadedBridge) {
      install(loadedBridge)
    } else {
      loadAppLifetimeIpcBridge().then(install, (error: unknown) =>
        console.error('[ipc-events] failed to load app IPC bridge:', error)
      )
    }
    return () => {
      disposed = true
      uninstall?.()
    }
  }, [])
}
