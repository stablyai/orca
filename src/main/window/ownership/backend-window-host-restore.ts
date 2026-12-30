import type { BrowserWindow } from 'electron'
import {
  BackendWindowRestoreResultSchema,
  type BackendWindowHostCoreCall,
  type BackendWindowRestore,
  type BackendWindowRestoreResult
} from '../../../shared/backend/backend-window-host-contract'
import type { PersistedOwnershipWindowRecord } from '../../../shared/window-ownership/window-claim-restore'
import { fullAppWindows, isAppWindowRendererCrashed } from '../app-window-registry'
import { appWindowList } from '../window-list/app-window-list-coordinator'
import type { PersistedWindowRecord } from '../window-list/window-list-types'
import type { DesktopRestoredWindowRecord } from './desktop-window-ownership-core'

type StartupRestoreContext = {
  readonly primaryWindow: BrowserWindow
  readonly windowListReady: Promise<readonly PersistedWindowRecord[]>
}

export type BackendWindowHostRestoreController = {
  readWindowRestore(): BackendWindowRestore | undefined
  restoredWindow(windowKey: string): DesktopRestoredWindowRecord | undefined
  restoreStartupWindows(
    primaryWindow: BrowserWindow,
    windowListReady: Promise<readonly PersistedWindowRecord[]>
  ): Promise<void>
  onBackendConnectionChanged(connected: boolean, incarnation?: string | null): void
  resumeAfterQuitAborted(): void
  dispose(): void
}

const hasSecondaryRecord = (records: readonly PersistedWindowRecord[]): boolean =>
  records.some((record) => record.kind !== 'main')

const toOwnershipRecords = (
  records: readonly PersistedWindowRecord[]
): PersistedOwnershipWindowRecord[] =>
  records.map(({ windowKey, kind, parentWindowKey, payload }) => ({
    windowKey,
    kind,
    ...(parentWindowKey !== undefined ? { parentWindowKey } : {}),
    ...(payload !== undefined ? { payload } : {})
  }))

const liveRegisteredWindowKeys = (): string[] =>
  fullAppWindows()
    .filter((entry) => !isAppWindowRendererCrashed(entry))
    .map((entry) => entry.windowKey)

/** Coordinates startup secondary-window restore and backend-restart claim reseed in backend mode. */
export function createBackendWindowHostRestore(deps: {
  readonly readOwners: () => Readonly<Record<string, string>>
  readonly invoke: (call: BackendWindowHostCoreCall) => Promise<unknown>
  readonly isQuitting: () => boolean
  readonly clearStaleReaderIfNeeded: () => void
  readonly onConnectedSync?: () => void
}): BackendWindowHostRestoreController {
  const { invoke, isQuitting, clearStaleReaderIfNeeded, onConnectedSync } = deps
  const restoredByKey = new Map<string, DesktopRestoredWindowRecord>()
  let connected = false
  let currentIncarnation: string | undefined
  let lastSyncedIncarnation: string | undefined
  let needsStartupFinish = false
  let startupCtx: StartupRestoreContext | null = null
  let startupRestoreDone = false
  let startupRestoreInFlight = false
  let startupRestoreInterrupted = false
  let finishing = false
  let retry: ReturnType<typeof setTimeout> | undefined
  let postedKeys: string[] = []
  let disposed = false

  const currentRecords = () =>
    startupRestoreDone
      ? appWindowList.snapshot()
      : [...appWindowList.pendingLaunchRecords(), ...appWindowList.snapshot()]

  const readWindowRestore = (): BackendWindowRestore | undefined => {
    postedKeys = []
    if (disposed) {
      return undefined
    }
    // The asynchronous list read can finish before the primary window opens.
    const records = startupCtx ? currentRecords() : appWindowList.pendingLaunchRecords()
    const hasRestore = startupCtx
      ? hasSecondaryRecord(records)
      : records.some((record) => record.kind === 'tab')
    if (!hasRestore) {
      return undefined
    }
    needsStartupFinish = true
    postedKeys = records
      .filter((record) => record.kind !== 'main')
      .map((record) => record.windowKey)
    const keys = new Set(postedKeys)
    return {
      records: toOwnershipRecords(records),
      owners: Object.fromEntries(
        Object.entries(deps.readOwners()).filter(([, key]) => keys.has(key))
      )
    }
  }

  const clearRetry = () => {
    clearTimeout(retry)
    retry = undefined
  }

  const scheduleRetry = () => {
    if (retry || disposed || !connected || isQuitting()) {
      return
    }
    retry = setTimeout(() => {
      retry = undefined
      void sync()
    }, 5000)
    retry.unref?.()
  }

  const finish = async (): Promise<void> => {
    if (
      disposed ||
      !connected ||
      finishing ||
      isQuitting() ||
      currentIncarnation === lastSyncedIncarnation
    ) {
      return
    }
    const target = currentIncarnation
    finishing = true
    try {
      const keys = liveRegisteredWindowKeys()
      const result = await invoke({ call: 'finishRestore', args: { registeredWindowKeys: keys } })
      if (connected && !disposed && target === currentIncarnation && result !== false) {
        lastSyncedIncarnation = target
        clearRetry()
        if (!hasSecondaryRecord(appWindowList.snapshot())) {
          clearStaleReaderIfNeeded()
        }
        return
      }
    } catch (error) {
      console.warn('[window-ownership] Backend finishRestore failed:', error)
    } finally {
      finishing = false
    }
    if (target !== currentIncarnation) {
      void sync()
    } else {
      scheduleRetry()
    }
  }

  const invokeRestore = async (
    records: readonly PersistedWindowRecord[]
  ): Promise<BackendWindowRestoreResult['restorable']> => {
    const raw = await invoke({ call: 'restore', args: { records: toOwnershipRecords(records) } })
    return BackendWindowRestoreResultSchema.parse(raw).restorable
  }

  const runStartupRestore = async (): Promise<void> => {
    if (
      disposed ||
      startupRestoreDone ||
      startupRestoreInFlight ||
      startupRestoreInterrupted ||
      !startupCtx
    ) {
      return
    }
    const { primaryWindow, windowListReady } = startupCtx
    const finishDestroyedPrimary = () => {
      startupRestoreDone = true
      return needsStartupFinish ? finish() : undefined
    }
    if (primaryWindow.isDestroyed()) {
      return finishDestroyedPrimary()
    }
    const records = await windowListReady.catch((): readonly PersistedWindowRecord[] => [])
    if (disposed || startupRestoreDone || startupRestoreInFlight || startupRestoreInterrupted) {
      return
    }
    if (primaryWindow.isDestroyed()) {
      return finishDestroyedPrimary()
    }
    if (!hasSecondaryRecord(records)) {
      startupRestoreDone = true
      if (!needsStartupFinish) {
        lastSyncedIncarnation = currentIncarnation
      } else {
        await finish()
      }
      await appWindowList.restoreSecondaryWindowsAfterPrimary(primaryWindow).catch((error) => {
        console.warn('[window-list] Secondary window restore failed:', error)
      })
      return
    }
    if (!connected || isQuitting()) {
      // Wait for backend connection (while not quitting) before planning restore so window-list.json is never pruned early.
      return
    }
    startupRestoreInFlight = true
    let restoredIncarnation: string | undefined
    try {
      const result = await appWindowList.restoreSecondaryWindowsAfterPrimary(primaryWindow, {
        prepareRestore: async () => {
          restoredIncarnation = currentIncarnation
          try {
            if (!connected) {
              throw new Error('Backend unavailable for startup window restore.')
            }
            const restorable = await invokeRestore(records)
            restoredByKey.clear()
            for (const item of restorable) {
              restoredByKey.set(item.windowKey, {
                kind: item.kind,
                payload: item.payload,
                title: item.title
              })
            }
          } catch (error) {
            restoredByKey.clear()
            startupRestoreInterrupted = false
            if (!startupRestoreInFlight) {
              if (currentIncarnation !== restoredIncarnation) {
                void sync()
              } else {
                scheduleRetry()
              }
            }
            throw error
          }
        },
        onComplete: async () => {
          restoredByKey.clear()
          startupRestoreInterrupted = false
          startupRestoreInFlight = false
          startupRestoreDone = true
          await finish()
        }
      })
      if (result.aborted) {
        if (!startupRestoreDone) {
          startupRestoreInterrupted = true
        }
        return
      }
    } catch (error) {
      restoredByKey.clear()
      console.warn('[window-list] Secondary window restore failed in backend mode:', error)
    } finally {
      startupRestoreInFlight = false
    }
    if (!startupRestoreDone && !startupRestoreInterrupted && connected && !disposed) {
      if (currentIncarnation !== restoredIncarnation) {
        void sync()
      } else {
        scheduleRetry()
      }
    }
  }

  function sync(): Promise<void> {
    if (disposed || !connected || isQuitting() || !startupCtx) {
      return Promise.resolve()
    }
    return startupRestoreDone ? finish() : runStartupRestore()
  }

  return {
    readWindowRestore,
    restoredWindow: (windowKey) => restoredByKey.get(windowKey),
    restoreStartupWindows(primaryWindow, windowListReady) {
      startupCtx = { primaryWindow, windowListReady }
      return runStartupRestore()
    },
    onBackendConnectionChanged(nextConnected, rawIncarnation) {
      if (disposed) {
        return
      }
      connected = nextConnected
      if (!nextConnected) {
        clearRetry()
        return
      }
      const incarnation = rawIncarnation ?? undefined
      const changed = incarnation === undefined || incarnation !== currentIncarnation
      if (currentIncarnation !== undefined && changed) {
        needsStartupFinish = true
      }
      if (currentIncarnation === undefined && startupRestoreDone && !needsStartupFinish) {
        lastSyncedIncarnation = incarnation
      }
      currentIncarnation = incarnation
      onConnectedSync?.()
      if (postedKeys.length && !isQuitting()) {
        const current = new Set(currentRecords().map((record) => record.windowKey))
        for (const windowKey of postedKeys) {
          if (!current.has(windowKey)) {
            void invoke({ call: 'closing', args: { windowKey, bounds: null } }).catch((error) =>
              console.warn('[window-ownership] Closing restored window failed:', error)
            )
          }
        }
      }
      postedKeys = []
      void sync()
    },
    resumeAfterQuitAborted() {
      void sync()
    },
    dispose() {
      disposed = true
      clearRetry()
      restoredByKey.clear()
      startupCtx = null
    }
  }
}
