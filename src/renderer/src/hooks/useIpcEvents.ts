import { useEffect, useLayoutEffect, useState } from 'react'
import { appStoreActions } from '@/store/actions'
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
  const [fatalError, setFatalError] = useState<unknown>(null)
  if (fatalError !== null) {
    throw fatalError
  }

  // Subscribe before both the managed gate and profile hydration start their passive
  // effects. The lazy bridge can arrive after the first status read has finished.
  useLayoutEffect(() => {
    return window.api.orcaProfiles?.onAuthStatusChanged?.(() => {
      void appStoreActions.fetchOrcaProfileAuthStatus()
    })
  }, [])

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
      loadAppLifetimeIpcBridge().then(
        (bridge) => {
          try {
            install(bridge)
          } catch (error: unknown) {
            if (!disposed) {
              setFatalError(error)
            }
          }
        },
        (error: unknown) => {
          if (!disposed) {
            setFatalError(error)
          }
        }
      )
    }
    return () => {
      disposed = true
      uninstall?.()
    }
  }, [])
}
