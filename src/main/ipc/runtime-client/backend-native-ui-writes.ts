import { WILL_QUIT_TEARDOWN_DEADLINE_MS } from '#shared/app-lifecycle/shutdown/quit-teardown-deadline'
import {
  MAIN_OWNED_UI_KEYS,
  type MainOwnedUiKey,
  type MainOwnedUiUpdates
} from '#shared/backend/backend-desktop-core-contract'
import { errorMessage } from '#shared/errors/error-message'
import type { PersistedUIState } from '#shared/orca-profiles/persisted-ui-state-types'
import { backendRoleMessages } from '../../backend-desktop/backend-supervisor-state'
import type { DetachedNativeSettingsProjection } from '../../core-desktop/native-settings-projection'
import { settleWithinMs } from '../../startup/quit/quit-teardown-deadline'
import type { PersistedWindowRecord } from '../../window/window-list/window-list-types'
import { createBackendDesktopCoreCalls, type BackendDesktopCoreClient } from './backend-core-calls'
import type { BackendRuntimeControlClient } from './backend-runtime-forwarding'

const MAIN_WINDOW_PLACE_KEYS: readonly (keyof PersistedUIState)[] = [
  'windowBounds',
  'windowMaximized',
  'windowFullScreen'
]
// Windows WSL auth sync can take 5-10s; keep 2s on macOS/Linux where that step is a no-op.
const PLAIN_RESTART_TIMEOUT_MS =
  process.platform === 'win32' ? WILL_QUIT_TEARDOWN_DEADLINE_MS : 2_000

type CoreUiClient = Pick<BackendDesktopCoreClient, 'saveNativeUiState' | 'prepareRestart'>

export type BackendNativeUiWrites = {
  seedMainWindowPlace(windowListReady: Promise<readonly PersistedWindowRecord[]>): Promise<void>
  applyIncomingUi(ui: Readonly<PersistedUIState>): void
  onConnectionChanged(connected: boolean): void
  flushOrThrow(): Promise<void>
  flushForQuit(): Promise<void>
  prepareRestart(): Promise<void>
  preparePlainRestart(timeoutMs?: number, reason?: 'windows-administrator'): Promise<void>
  dispose(): void
}

/** Keeps main's session UI values, resends them on reconnect, and prepares restarts over `desktop:core`. */
export function createBackendNativeUiWrites(options: {
  nativeSettings: DetachedNativeSettingsProjection
  backend?: BackendRuntimeControlClient | null
  desktopCore?: CoreUiClient
}): BackendNativeUiWrites {
  const { nativeSettings } = options
  const desktopCore = options.desktopCore ?? createBackendDesktopCoreCalls(options.backend)
  let connected = false
  let disposed = false
  let connectCount = 0
  let activePump: Promise<void> | null = null
  let lastPumpError: unknown = null
  const sessionValues = new Map<MainOwnedUiKey, PersistedUIState[MainOwnedUiKey]>()
  const dirty = new Set<MainOwnedUiKey>()

  const startPump = (): Promise<void> => {
    if (activePump) {
      return activePump
    }
    lastPumpError = null
    activePump = (async () => {
      while (!disposed && connected && dirty.size > 0) {
        const sentConnect = connectCount
        const batch = [...dirty].map((key) => [key, sessionValues.get(key)] as const)
        const updates: MainOwnedUiUpdates = Object.fromEntries(batch)
        try {
          await desktopCore.saveNativeUiState(updates)
        } catch (error) {
          // A fresh connection arrived while the dead backend's RPC unwound: resend immediately.
          if (connected && !disposed && connectCount !== sentConnect) {
            continue
          }
          lastPumpError = error
          break
        }
        if (connectCount !== sentConnect) {
          continue
        }
        for (const [key, value] of batch) {
          if (Object.is(sessionValues.get(key), value)) {
            dirty.delete(key)
          }
        }
      }
    })().finally(() => {
      activePump = null
      if (!disposed && connected && dirty.size > 0 && lastPumpError === null) {
        void startPump()
      }
    })
    return activePump
  }

  const flushOrThrow = async (): Promise<void> => {
    const disconnected = () => new Error(backendRoleMessages('runtime').disconnected)
    while (dirty.size > 0 || activePump) {
      await (activePump ?? (connected && !disposed ? startPump() : Promise.reject(disconnected())))
      if (dirty.size > 0 && lastPumpError) {
        throw lastPumpError
      }
      if (dirty.size > 0 && (!connected || disposed)) {
        throw disconnected()
      }
    }
  }

  nativeSettings.setCoreWriteHandler((request) => {
    if (request.kind === 'flush-pending') {
      return flushOrThrow().catch(() => {})
    }
    let added = false
    for (const key of MAIN_OWNED_UI_KEYS) {
      const value = request.updates[key]
      if (value === undefined) {
        continue
      }
      sessionValues.set(key, value)
      dirty.add(key)
      added = true
    }
    if (added && connected && !disposed) {
      void startPump()
    }
    return Promise.resolve()
  })

  return {
    seedMainWindowPlace: async (windowListReady) => {
      const records = await windowListReady.catch((): readonly PersistedWindowRecord[] => [])
      const main = records.find((entry) => entry.kind === 'main')
      if (!main || disposed) {
        return
      }
      nativeSettings.applyUi({
        ...nativeSettings.getUI(),
        windowBounds: main.bounds,
        windowMaximized: main.maximized === true,
        windowFullScreen: main.fullScreen === true
      })
    },
    applyIncomingUi: (ui) => {
      const skip = new Set<keyof PersistedUIState>(MAIN_WINDOW_PLACE_KEYS)
      for (const key of dirty) {
        skip.add(key)
      }
      for (const key of sessionValues.keys()) {
        // The renderer also writes dismissedUpdateVersion, so snapshots stay allowed once confirmed.
        if (key !== 'dismissedUpdateVersion') {
          skip.add(key)
        }
      }
      if (!dirty.has('dismissedUpdateVersion')) {
        sessionValues.delete('dismissedUpdateVersion')
      }
      nativeSettings.applyUi(ui, skip)
    },
    onConnectionChanged: (isConnected) => {
      connected = isConnected
      if (!isConnected || disposed) {
        return
      }
      connectCount += 1
      lastPumpError = null
      for (const key of sessionValues.keys()) {
        dirty.add(key)
      }
      if (dirty.size > 0) {
        void startPump()
      }
    },
    flushOrThrow,
    flushForQuit: async () => {
      try {
        await flushOrThrow()
      } catch (error) {
        console.warn(
          '[quit] Failed to flush native UI writes before stopping backend:',
          errorMessage(error)
        )
      }
    },
    prepareRestart: async () => {
      await flushOrThrow()
      await desktopCore.prepareRestart()
    },
    preparePlainRestart: async (timeoutMs = PLAIN_RESTART_TIMEOUT_MS, reason) => {
      const run = async (): Promise<void> => {
        let saveError: unknown
        try {
          await flushOrThrow()
        } catch (error) {
          saveError = error
        }
        await desktopCore.prepareRestart(reason)
        if (saveError !== undefined) {
          throw saveError
        }
      }
      const outcome = await settleWithinMs(run(), timeoutMs)
      if (outcome.outcome === 'timed-out') {
        throw new Error(`Restart preservation timed out after ${timeoutMs}ms`)
      }
      if (outcome.outcome === 'failed') {
        throw outcome.error
      }
    },
    dispose: () => {
      disposed = true
      nativeSettings.setCoreWriteHandler(null)
    }
  }
}
