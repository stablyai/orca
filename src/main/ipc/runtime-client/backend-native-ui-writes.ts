import {
  MAIN_OWNED_UI_KEYS,
  type MainOwnedUiKey,
  type MainOwnedUiUpdates
} from '../../../shared/backend/backend-desktop-core-contract'
import type { PersistedUIState } from '../../../shared/orca-profiles/persisted-ui-state-types'
import { backendRoleMessages } from '../../backend-desktop/backend-supervisor-state'
import type { DetachedNativeSettingsProjection } from '../../core-desktop/native-settings-projection'
import { createBackendDesktopCoreCalls, type BackendDesktopCoreClient } from './backend-core-calls'
import type { BackendRuntimeControlClient } from './backend-runtime-forwarding'

const OWNED_KEYS = new Set<string>(MAIN_OWNED_UI_KEYS)
type CoreUiClient = Pick<
  BackendDesktopCoreClient,
  'saveNativeUiState' | 'readNativeUiState' | 'prepareRestart'
>

export type BackendNativeUiWrites = {
  applyIncomingUi(ui: Readonly<PersistedUIState>, sinceSeq?: number): void
  currentSeq(): number
  onConnectionChanged(connected: boolean): void
  flushOrThrow(): Promise<void>
  flushBestEffort(): Promise<void>
  prepareRestart(): Promise<void>
  dispose(): void
}

/** Queues main's 10 UI keys one at a time over `desktop:core`, protects unconfirmed keys, and prepares restarts. */
export function createBackendNativeUiWrites(options: {
  nativeSettings: DetachedNativeSettingsProjection
  backend?: BackendRuntimeControlClient | null
  desktopCore?: CoreUiClient
}): BackendNativeUiWrites {
  const { nativeSettings } = options
  const desktopCore = options.desktopCore ?? createBackendDesktopCoreCalls(options.backend)
  let connected = false
  let disposed = false
  let hydrated = false
  let epoch = 0
  let hydratingEpoch: number | null = null
  let nextSeq = 0
  let activePump: Promise<void> | null = null
  let lastPumpError: unknown = null
  const pending = new Map<
    MainOwnedUiKey,
    { seq: number; value: PersistedUIState[MainOwnedUiKey] }
  >()
  const lastLocalSeq = new Map<MainOwnedUiKey, number>()

  const startPump = (): Promise<void> => {
    if (activePump) {
      return activePump
    }
    lastPumpError = null
    activePump = (async () => {
      while (!disposed && connected && pending.size > 0) {
        const sentEpoch = epoch
        const sent = [...pending.entries()]
        const batchSeq = Math.max(...sent.map(([, entry]) => entry.seq))
        const updates: MainOwnedUiUpdates = Object.fromEntries(
          sent.map(([key, entry]) => [key, entry.value])
        )
        try {
          await desktopCore.saveNativeUiState(batchSeq, updates)
        } catch (error) {
          // A fresh connection arrived while the dead backend's RPC unwound: resend immediately.
          if (connected && !disposed && epoch !== sentEpoch) {
            continue
          }
          lastPumpError = error
          break
        }
        for (const [key, entry] of sent) {
          if (pending.get(key)?.seq === entry.seq) {
            pending.delete(key)
          }
        }
      }
    })().finally(() => {
      activePump = null
      if (!disposed && connected && pending.size > 0 && lastPumpError === null) {
        void startPump()
      }
    })
    return activePump
  }

  const applyIncomingUi = (ui: Readonly<PersistedUIState>, sinceSeq?: number): void => {
    hydrated = true
    const skip = new Set<keyof PersistedUIState>(pending.keys())
    for (const [key, seq] of lastLocalSeq) {
      if (sinceSeq !== undefined && seq > sinceSeq) {
        skip.add(key)
      }
    }
    nativeSettings.applyUi(ui, skip)
  }

  const flushOrThrow = async (): Promise<void> => {
    const disconnected = () => new Error(backendRoleMessages('runtime').disconnected)
    while (pending.size > 0 || activePump) {
      await (activePump ?? (connected && !disposed ? startPump() : Promise.reject(disconnected())))
      if (pending.size > 0 && lastPumpError) {
        throw lastPumpError
      }
      if (pending.size > 0 && (!connected || disposed)) {
        throw disconnected()
      }
    }
  }
  const flushBestEffort = (): Promise<void> => flushOrThrow().catch(() => {})

  nativeSettings.setCoreWriteHandler((request) => {
    if (request.kind === 'flush-pending') {
      return flushBestEffort()
    }
    const entries = Object.entries(request.updates).filter(
      (pair): pair is [MainOwnedUiKey, NonNullable<PersistedUIState[MainOwnedUiKey]>] =>
        OWNED_KEYS.has(pair[0]) && pair[1] !== undefined
    )
    if (entries.length > 0) {
      const seq = ++nextSeq
      for (const [key, value] of entries) {
        pending.set(key, { seq, value })
        lastLocalSeq.set(key, seq)
      }
      if (connected && !disposed) {
        void startPump()
      }
    }
    return Promise.resolve()
  })

  return {
    applyIncomingUi,
    currentSeq: () => nextSeq,
    onConnectionChanged: (isConnected) => {
      connected = isConnected
      epoch += 1
      if (!isConnected || disposed) {
        return
      }
      lastPumpError = null
      if (pending.size > 0) {
        void startPump()
      }
      if (!hydrated && hydratingEpoch !== epoch) {
        const cur = epoch
        const since = nextSeq
        hydratingEpoch = cur
        void desktopCore
          .readNativeUiState()
          .then(
            (ui) => !disposed && cur === epoch && applyIncomingUi(ui, since),
            () => {}
          )
          .finally(() => {
            if (hydratingEpoch === cur) {
              hydratingEpoch = null
            }
          })
      }
    },
    flushOrThrow,
    flushBestEffort,
    prepareRestart: async () => {
      await flushOrThrow()
      await desktopCore.prepareRestart()
    },
    dispose: () => {
      disposed = true
      nativeSettings.setCoreWriteHandler(null)
    }
  }
}
