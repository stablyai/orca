import type { BrowserWindow } from 'electron'
import {
  BackendWindowRestoreResultSchema,
  type BackendWindowHostCoreCall,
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
  let sawBackendRestart = false
  let startupCtx: StartupRestoreContext | null = null
  let startupRestoreDone = false
  let startupRestoreInFlight = false
  let startupRestoreInterrupted = false
  let reseedInFlight: Promise<void> | null = null
  let reseedPending = false
  let reseedDeferredForQuit = false
  let disposed = false

  const invokeRestore = async (
    records: readonly PersistedWindowRecord[]
  ): Promise<BackendWindowRestoreResult['restorable']> => {
    const raw = await invoke({ call: 'restore', args: { records: toOwnershipRecords(records) } })
    return BackendWindowRestoreResultSchema.parse(raw).restorable
  }

  const reseedLiveWindows = async (): Promise<void> => {
    if (disposed || !connected || startupRestoreInFlight || startupRestoreInterrupted) {
      return
    }
    if (reseedInFlight) {
      reseedPending = true
      return reseedInFlight
    }
    const run = (async () => {
      do {
        reseedPending = false
        if (disposed || !connected) {
          return
        }
        if (isQuitting()) {
          reseedDeferredForQuit = true
          return
        }
        reseedDeferredForQuit = false
        const targetIncarnation = currentIncarnation
        const records = appWindowList.snapshot()
        if (!hasSecondaryRecord(records)) {
          try {
            if (sawBackendRestart) {
              await invoke({
                call: 'finishRestore',
                args: { registeredWindowKeys: liveRegisteredWindowKeys() }
              })
              if (disposed || !connected || currentIncarnation !== targetIncarnation) {
                continue
              }
            }
            lastSyncedIncarnation = targetIncarnation
            clearStaleReaderIfNeeded()
          } catch (error) {
            console.warn('[window-ownership] Backend restart finishRestore failed:', error)
          }
          continue
        }
        try {
          const restorable = await invokeRestore(records)
          if (disposed || !connected || currentIncarnation !== targetIncarnation) {
            continue
          }
          await invoke({
            call: 'finishRestore',
            args: { registeredWindowKeys: liveRegisteredWindowKeys() }
          })
          lastSyncedIncarnation = targetIncarnation
          if (restorable.length === 0) {
            clearStaleReaderIfNeeded()
          }
        } catch (error) {
          console.warn('[window-ownership] Backend restart reseed failed:', error)
        }
      } while (reseedPending && !disposed && connected)
    })()
    reseedInFlight = run
    try {
      await run
    } finally {
      if (reseedInFlight === run) {
        reseedInFlight = null
      }
    }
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
      return connected ? reseedLiveWindows() : undefined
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
      const targetIncarnation = currentIncarnation
      if (sawBackendRestart && connected && !isQuitting()) {
        try {
          await invoke({
            call: 'finishRestore',
            args: { registeredWindowKeys: liveRegisteredWindowKeys() }
          })
          if (currentIncarnation === targetIncarnation) {
            lastSyncedIncarnation = targetIncarnation
          }
        } catch (error) {
          console.warn('[window-ownership] Backend restart finishRestore failed:', error)
        }
      } else if (!sawBackendRestart) {
        lastSyncedIncarnation = currentIncarnation
      }
      await appWindowList.restoreSecondaryWindowsAfterPrimary(primaryWindow).catch((error) => {
        console.warn('[window-list] Secondary window restore failed:', error)
      })
      if (!disposed && connected && !isQuitting() && currentIncarnation !== lastSyncedIncarnation) {
        await reseedLiveWindows()
      }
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
            if (
              !startupRestoreInFlight &&
              !disposed &&
              connected &&
              !startupRestoreDone &&
              !isQuitting() &&
              currentIncarnation !== restoredIncarnation
            ) {
              void runStartupRestore()
            }
            throw error
          }
        },
        onComplete: async () => {
          restoredByKey.clear()
          startupRestoreInterrupted = false
          startupRestoreInFlight = false
          startupRestoreDone = true
          if (disposed || !connected) {
            return
          }
          if (currentIncarnation !== restoredIncarnation) {
            await reseedLiveWindows()
            return
          }
          lastSyncedIncarnation = currentIncarnation
          await invoke({
            call: 'finishRestore',
            args: { registeredWindowKeys: liveRegisteredWindowKeys() }
          }).catch((error) => {
            lastSyncedIncarnation = undefined
            console.warn('[window-ownership] finishRestore failed in backend mode:', error)
          })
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
    if (!disposed && connected && !startupRestoreInterrupted) {
      if (startupRestoreDone && currentIncarnation !== lastSyncedIncarnation) {
        await reseedLiveWindows()
      } else if (!startupRestoreDone && currentIncarnation !== restoredIncarnation) {
        await runStartupRestore()
      }
    }
  }

  return {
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
        return
      }
      const incarnation = rawIncarnation ?? undefined
      const changed = incarnation === undefined || incarnation !== currentIncarnation
      if (currentIncarnation !== undefined && changed) {
        sawBackendRestart = true
      }
      currentIncarnation = incarnation
      onConnectedSync?.()
      if (!startupRestoreDone && startupCtx) {
        if (!startupRestoreInFlight && !startupRestoreInterrupted) {
          void runStartupRestore()
        }
        return
      }
      if (changed || currentIncarnation !== lastSyncedIncarnation) {
        void reseedLiveWindows()
      }
    },
    resumeAfterQuitAborted() {
      if (disposed || !connected || isQuitting()) {
        return
      }
      if (!startupRestoreDone && startupCtx) {
        if (!startupRestoreInFlight && !startupRestoreInterrupted) {
          void runStartupRestore()
        }
        return
      }
      if (reseedDeferredForQuit || currentIncarnation !== lastSyncedIncarnation) {
        reseedDeferredForQuit = false
        void reseedLiveWindows()
      }
    },
    dispose() {
      disposed = true
      reseedDeferredForQuit = false
      restoredByKey.clear()
      startupCtx = null
    }
  }
}
