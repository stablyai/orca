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
import {
  BACKEND_RESTART_LAYOUT_HOLD_TIMEOUT_MS,
  createBackendLayoutRestoreHold,
  type BackendLayoutRestoreHold
} from './backend-layout-restore-hold'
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
  waitForLayoutRestore(signal?: AbortSignal): Promise<void> | undefined
  onBackendConnectionChanged(
    connected: boolean,
    incarnation?: string | null,
    unavailable?: boolean
  ): void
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

async function reseedIncarnation(ctx: {
  readonly targetIncarnation: string | undefined
  readonly sawBackendRestart: boolean
  readonly layoutHold: BackendLayoutRestoreHold
  readonly invokeRestore: (
    records: readonly PersistedWindowRecord[]
  ) => Promise<BackendWindowRestoreResult['restorable']>
  readonly invokeFinishRestore: () => Promise<void>
  readonly isStillCurrent: () => boolean
  readonly markSynced: () => void
  readonly clearStaleReaderIfNeeded: () => void
}): Promise<void> {
  const {
    targetIncarnation,
    sawBackendRestart,
    layoutHold,
    invokeRestore,
    invokeFinishRestore,
    isStillCurrent,
    markSynced,
    clearStaleReaderIfNeeded
  } = ctx
  const records = appWindowList.snapshot()
  if (!hasSecondaryRecord(records)) {
    try {
      if (sawBackendRestart) {
        await invokeFinishRestore()
        if (!isStillCurrent()) {
          return
        }
      }
      markSynced()
      clearStaleReaderIfNeeded()
      layoutHold.releaseFor(targetIncarnation)
    } catch (error) {
      console.warn('[window-ownership] Backend restart finishRestore failed:', error)
      layoutHold.failFor(targetIncarnation, 'Backend restart finishRestore failed.')
    }
    return
  }
  try {
    const restorable = await invokeRestore(records)
    if (!isStillCurrent()) {
      return
    }
    layoutHold.releaseFor(targetIncarnation)
    await invokeFinishRestore()
    markSynced()
    if (restorable.length === 0) {
      clearStaleReaderIfNeeded()
    }
  } catch (error) {
    console.warn('[window-ownership] Backend restart reseed failed:', error)
    layoutHold.failFor(targetIncarnation, 'Backend restart reseed failed.')
  }
}

async function finishEmptyStartupRestore(ctx: {
  readonly primaryWindow: BrowserWindow
  readonly targetIncarnation: string | undefined
  readonly sawBackendRestart: boolean
  readonly connected: boolean
  readonly isQuitting: () => boolean
  readonly layoutHold: BackendLayoutRestoreHold
  readonly invokeFinishRestore: () => Promise<void>
  readonly isSameIncarnation: () => boolean
  readonly markSynced: () => void
}): Promise<void> {
  const {
    primaryWindow,
    targetIncarnation,
    sawBackendRestart,
    connected,
    isQuitting,
    layoutHold,
    invokeFinishRestore,
    isSameIncarnation,
    markSynced
  } = ctx
  if (sawBackendRestart && connected && !isQuitting()) {
    try {
      await invokeFinishRestore()
      if (isSameIncarnation()) {
        markSynced()
        layoutHold.releaseFor(targetIncarnation)
      }
    } catch (error) {
      console.warn('[window-ownership] Backend restart finishRestore failed:', error)
      layoutHold.failFor(targetIncarnation, 'Backend restart finishRestore failed.')
    }
  } else if (!sawBackendRestart) {
    markSynced()
  } else if (connected && isQuitting()) {
    layoutHold.failFor(targetIncarnation, 'Deferred backend layout restore while quitting.')
  }
  await appWindowList.restoreSecondaryWindowsAfterPrimary(primaryWindow).catch((error) => {
    console.warn('[window-list] Secondary window restore failed:', error)
  })
}

const storeRestoredRecords = (
  target: Map<string, DesktopRestoredWindowRecord>,
  restorable: BackendWindowRestoreResult['restorable']
): void => {
  target.clear()
  for (const item of restorable) {
    target.set(item.windowKey, { kind: item.kind, payload: item.payload, title: item.title })
  }
}

/** Coordinates startup secondary-window restore and backend-restart claim reseed in backend mode. */
export function createBackendWindowHostRestore(deps: {
  readonly invoke: (call: BackendWindowHostCoreCall) => Promise<unknown>
  readonly isQuitting: () => boolean
  readonly clearStaleReaderIfNeeded: () => void
  readonly onConnectedSync?: () => void
  readonly layoutRestoreHoldTimeoutMs?: number
}): BackendWindowHostRestoreController {
  const {
    invoke,
    isQuitting,
    clearStaleReaderIfNeeded,
    onConnectedSync,
    layoutRestoreHoldTimeoutMs = BACKEND_RESTART_LAYOUT_HOLD_TIMEOUT_MS
  } = deps
  const restoredByKey = new Map<string, DesktopRestoredWindowRecord>()
  const layoutHold = createBackendLayoutRestoreHold(layoutRestoreHoldTimeoutMs)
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
  const markSynced = (incarnation: string | undefined): void => {
    lastSyncedIncarnation = incarnation
  }
  const canResumeWork = (): boolean =>
    !disposed && connected && !startupRestoreInFlight && !startupRestoreInterrupted

  const invokeFinishRestore = (): Promise<void> =>
    invoke({
      call: 'finishRestore',
      args: { registeredWindowKeys: liveRegisteredWindowKeys() }
    }).then(() => {})

  const reseedLiveWindows = async (): Promise<void> => {
    if (!canResumeWork()) {
      if (!disposed && connected && startupRestoreInterrupted) {
        layoutHold.releaseFor(currentIncarnation)
      }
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
          layoutHold.failFor(currentIncarnation, 'Deferred backend layout restore while quitting.')
          return
        }
        reseedDeferredForQuit = false
        const targetIncarnation = currentIncarnation
        await reseedIncarnation({
          targetIncarnation,
          sawBackendRestart,
          layoutHold,
          invokeRestore,
          invokeFinishRestore,
          isStillCurrent: () => !disposed && connected && currentIncarnation === targetIncarnation,
          markSynced: () => markSynced(targetIncarnation),
          clearStaleReaderIfNeeded
        })
      } while (reseedPending && !disposed && connected)
    })()
    reseedInFlight = run
    try {
      await run
    } finally {
      if (reseedInFlight === run) {
        reseedInFlight = null
      }
      if (reseedPending && canResumeWork()) {
        void reseedLiveWindows()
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
      await finishEmptyStartupRestore({
        primaryWindow,
        targetIncarnation,
        sawBackendRestart,
        connected,
        isQuitting,
        layoutHold,
        invokeFinishRestore,
        isSameIncarnation: () => currentIncarnation === targetIncarnation,
        markSynced: () => markSynced(targetIncarnation)
      })
      if (!disposed && connected && !isQuitting() && currentIncarnation !== lastSyncedIncarnation) {
        await reseedLiveWindows()
      }
      return
    }
    if (!connected || isQuitting()) {
      // Wait for backend connection (while not quitting) before planning restore so window-list.json is never pruned early.
      if (connected && isQuitting()) {
        layoutHold.failFor(currentIncarnation, 'Deferred startup layout restore while quitting.')
      }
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
            if (!disposed && connected && currentIncarnation === restoredIncarnation) {
              layoutHold.releaseFor(restoredIncarnation)
            }
            storeRestoredRecords(restoredByKey, restorable)
          } catch (error) {
            layoutHold.failFor(restoredIncarnation, 'Startup layout restore failed.')
            restoredByKey.clear()
            startupRestoreInterrupted = false
            if (
              canResumeWork() &&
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
          await invokeFinishRestore().catch((error) => {
            lastSyncedIncarnation = undefined
            console.warn('[window-ownership] finishRestore failed in backend mode:', error)
          })
        }
      })
      if (result.aborted) {
        if (!startupRestoreDone) {
          startupRestoreInterrupted = true
        }
        layoutHold.failFor(restoredIncarnation, 'Startup layout restore aborted.')
        if (connected && currentIncarnation !== restoredIncarnation) {
          layoutHold.releaseFor(currentIncarnation)
        }
        return
      }
    } catch (error) {
      layoutHold.failFor(restoredIncarnation, 'Startup layout restore failed.')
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
    waitForLayoutRestore(signal?: AbortSignal): Promise<void> | undefined {
      if (disposed) {
        return Promise.reject(new Error('Backend window host restore disposed.'))
      }
      if (reseedDeferredForQuit && isQuitting()) {
        return Promise.reject(new Error('Backend layout restore deferred while quitting.'))
      }
      return layoutHold.wait(signal)
    },
    onBackendConnectionChanged(nextConnected, rawIncarnation, unavailable = false) {
      if (disposed) {
        return
      }
      connected = nextConnected
      if (!nextConnected) {
        if (unavailable) {
          layoutHold.failAll('Backend became unavailable before layout restore completed.')
        } else if (currentIncarnation !== undefined) {
          // Arm before retry traffic can enter so no layout.subscribe races the next incarnation's restore.
          layoutHold.arm(undefined)
        }
        return
      }
      const incarnation = rawIncarnation ?? undefined
      const changed = incarnation === undefined || incarnation !== currentIncarnation
      const isRestart = currentIncarnation !== undefined && changed
      if (isRestart) {
        sawBackendRestart = true
      }
      currentIncarnation = incarnation
      if (isRestart || layoutHold.isActive()) {
        layoutHold.bind(incarnation)
      }
      onConnectedSync?.()
      if (!startupRestoreDone && startupCtx) {
        if (!startupRestoreInFlight && !startupRestoreInterrupted) {
          void runStartupRestore()
        } else if (startupRestoreInterrupted) {
          layoutHold.releaseFor(incarnation)
        }
        return
      }
      if (changed || currentIncarnation !== lastSyncedIncarnation) {
        void reseedLiveWindows()
      } else {
        layoutHold.releaseFor(incarnation)
      }
    },
    resumeAfterQuitAborted() {
      if (disposed || !connected || isQuitting()) {
        return
      }
      if (!startupRestoreDone && startupCtx) {
        if (!startupRestoreInFlight && !startupRestoreInterrupted) {
          if (sawBackendRestart && currentIncarnation !== lastSyncedIncarnation) {
            layoutHold.bind(currentIncarnation)
          }
          void runStartupRestore()
        }
        return
      }
      if (reseedDeferredForQuit || currentIncarnation !== lastSyncedIncarnation) {
        reseedDeferredForQuit = false
        if (sawBackendRestart) {
          layoutHold.bind(currentIncarnation)
        }
        void reseedLiveWindows()
      }
    },
    dispose() {
      disposed = true
      reseedDeferredForQuit = false
      layoutHold.failAll('Backend window host restore disposed.')
      restoredByKey.clear()
      startupCtx = null
    }
  }
}
