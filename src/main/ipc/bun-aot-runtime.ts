import { app, BrowserWindow, ipcMain } from 'electron'
import {
  BUN_AOT_RUNTIME_PROGRESS_CHANNEL,
  type BunAotRuntimeStatus
} from '../../shared/runtime/bun-aot-runtime-contract'
import { ORCA_DISABLE_BUN_AOT_RUNTIME_ENV } from '../../shared/runtime/desktop-bun-aot-runtime'
import type { Store } from '../persistence/loading-store/store'
import { createBunAotCliMarkerSync, resolveBunAotTarget } from '../runtime/bun-aot-runtime-download'
import {
  createBunAotRuntimeLifecycleController,
  setBunAotRuntimePrestageHandler
} from '../runtime/bun-aot-runtime-lifecycle'
import {
  BunAotRuntimeManager,
  initializeInstalledBunAotRuntime,
  trackBunAotRuntimeBootOutcome
} from '../runtime/bun-aot-runtime-manager'
import { isTrustedUIRenderer } from './ui'

type BootState = {
  manager: BunAotRuntimeManager | null
  lifecycleStarted: boolean
  handlersRegistered: boolean
  bootTracked: boolean
  preparePromise: Promise<boolean>
}

let bootState: BootState | null = null

function getOrCreateBootState(store: Store): BootState {
  if (bootState) {
    return bootState
  }
  const userDataPath = app.getPath('userData')
  const appVersion = app.getVersion()
  const preparePromise = initializeInstalledBunAotRuntime({
    enabled: store.getSettings().experimentalBunAotRuntime === true,
    userDataPath,
    appVersion,
    trackBoot: false
  }).catch(() => false)
  bootState = {
    manager: null,
    lifecycleStarted: false,
    handlersRegistered: false,
    bootTracked: false,
    preparePromise
  }
  return bootState
}

function getOrCreateManager(state: BootState): BunAotRuntimeManager {
  state.manager ??= new BunAotRuntimeManager(app.getPath('userData'), app.getVersion())
  return state.manager
}

/** Resolves the installed Bun AOT binary before any helper process spawns on desktop or serve. */
export async function prepareBunAotRuntimeForBoot(store: Store): Promise<boolean> {
  return getOrCreateBootState(store).preparePromise
}

/** Starts pruning, update pre-staging, boot self-heal, and boot telemetry once telemetry is ready. */
export async function startBunAotRuntimeLifecycle(store: Store): Promise<BunAotRuntimeManager> {
  const state = getOrCreateBootState(store)
  const binaryPresent = await state.preparePromise
  const manager = getOrCreateManager(state)
  if (!state.bootTracked) {
    state.bootTracked = true
    const enabled =
      store.getSettings().experimentalBunAotRuntime === true &&
      process.env[ORCA_DISABLE_BUN_AOT_RUNTIME_ENV] !== '1' &&
      resolveBunAotTarget() !== null
    if (enabled) {
      trackBunAotRuntimeBootOutcome(binaryPresent)
    }
  }
  if (!state.lifecycleStarted) {
    state.lifecycleStarted = true
    const userDataPath = app.getPath('userData')
    const appVersion = app.getVersion()
    const isEnabled = (): boolean => store.getSettings().experimentalBunAotRuntime === true
    const syncMarker = createBunAotCliMarkerSync({ userDataPath, appVersion, isEnabled })
    void syncMarker(binaryPresent)
    const unsubscribeSettings = store.onSettingsChanged((updates) => {
      if ('experimentalBunAotRuntime' in updates) {
        void syncMarker()
      }
    })
    const unsubscribeManager = manager.subscribe((status) => {
      if (status.state === 'ready') {
        void syncMarker(true)
      } else if (status.state === 'not-installed') {
        void syncMarker(false)
      }
    })
    const lifecycle = createBunAotRuntimeLifecycleController({
      userDataPath,
      appVersion,
      isEnabled,
      manager
    })
    setBunAotRuntimePrestageHandler((nextVersion) => lifecycle.prestageForUpdate(nextVersion))
    app.once('will-quit', () => {
      unsubscribeSettings()
      unsubscribeManager()
      setBunAotRuntimePrestageHandler(null)
      lifecycle.dispose()
    })
    lifecycle.onBootInitialized(binaryPresent)
  }
  return manager
}

export function registerBunAotRuntimeHandlers(store: Store): void {
  const state = getOrCreateBootState(store)
  void startBunAotRuntimeLifecycle(store)
  if (state.handlersRegistered) {
    return
  }
  state.handlersRegistered = true
  const manager = getOrCreateManager(state)

  manager.subscribe((status: BunAotRuntimeStatus) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send(BUN_AOT_RUNTIME_PROGRESS_CHANNEL, status)
      }
    }
  })

  ipcMain.handle('app:bunAotRuntime:getStatus', (event) => {
    if (!isTrustedUIRenderer(event.sender)) {
      throw new Error('Unauthorized renderer')
    }
    return manager.getStatus()
  })

  ipcMain.handle('app:bunAotRuntime:install', (event) => {
    if (!isTrustedUIRenderer(event.sender)) {
      throw new Error('Unauthorized renderer')
    }
    return manager.install()
  })

  ipcMain.handle('app:bunAotRuntime:cancel', (event) => {
    if (!isTrustedUIRenderer(event.sender)) {
      throw new Error('Unauthorized renderer')
    }
    return manager.cancel()
  })

  ipcMain.handle('app:bunAotRuntime:remove', (event) => {
    if (!isTrustedUIRenderer(event.sender)) {
      throw new Error('Unauthorized renderer')
    }
    return manager.remove()
  })
}
