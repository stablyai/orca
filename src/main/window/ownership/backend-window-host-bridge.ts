import { webContents, type BrowserWindow } from 'electron'
import * as runtime from '../../../shared/backend/backend-runtime-contract'
import {
  BACKEND_WINDOW_HOST_CORE_CHANNEL,
  WindowOwnershipSnapshotSchema,
  type BackendWindowHostAction,
  type BackendWindowHostCoreCall
} from '../../../shared/backend/backend-window-host-contract'
import {
  OWNERSHIP_HELD_INPUT_SETTLED_CHANNEL,
  type HeldPtyInputSegment,
  type OtherWindowTabOverview
} from '../../../shared/window-ownership/window-ownership-contracts'
import { EMPTY_WINDOW_OWNERSHIP_LOOKUP } from '../../../shared/window-ownership/window-ownership-lookup'
import {
  createWindowOwnershipSnapshotReader,
  type WindowOwnershipSnapshotReader
} from '../../../shared/window-ownership/window-ownership-snapshot-reader'
import {
  settleHeldPtyInput,
  type MainHeldPtyInputSegment
} from '../../ipc/pty/delivery/pty-window-holder-bridge'
import { setDesktopWindowHostActionHandler } from '../../ipc/runtime-client/backend-desktop-host-actions'
import type { BackendRuntimeControlClient } from '../../ipc/runtime-client/backend-runtime-forwarding'
import { windowTableRowOf } from '../../ipc/runtime-client/backend-worktree-visibility'
import { setWindowOwnershipReader } from '../../runtime/window-ownership/window-ownership-reader'
import { appWindowByKey } from '../app-window-registry'
import type { PersistedWindowRecord } from '../window-list/window-list-types'
import { createBackendWindowHostRestore } from './backend-window-host-restore'
import {
  createBackendWindowMenuSource,
  type BackendWindowMenuSource
} from './backend-window-menu-source'
import {
  createDesktopWindowHost,
  type DesktopWindowHost,
  type DesktopWindowHostDeps
} from './desktop-window-host'
import type { DesktopWindowOwnershipCore } from './desktop-window-ownership-core'
import { setBackendWindowOwnershipQuitHandler } from './window-ownership-quit'

export type BackendWindowHostBridgeDeps = Omit<DesktopWindowHostDeps, 'core'> & {
  readonly backend: BackendRuntimeControlClient
}
export type BackendWindowHostBridge = {
  readonly host: DesktopWindowHost
  readonly reader: WindowOwnershipSnapshotReader
  handleAction(action: BackendWindowHostAction): Promise<unknown>
  restoreStartupWindows(
    primaryWindow: BrowserWindow,
    windowListReady: Promise<readonly PersistedWindowRecord[]>
  ): Promise<void>
  onBackendConnectionChanged(connected: boolean, incarnation?: string | null): void
  dispose(): void
}

const strip = (segs: readonly MainHeldPtyInputSegment[]): HeldPtyInputSegment[] =>
  segs.map(({ data, inputKind, ackId }) =>
    ackId !== undefined ? { data, inputKind, ackId } : { data, inputKind }
  )

/** Main-side window-ownership bridge for backend mode. */
export function createBackendWindowHostBridge(
  deps: BackendWindowHostBridgeDeps
): BackendWindowHostBridge {
  const reader = createWindowOwnershipSnapshotReader()
  const closing = new Set<string>()
  let quitFrozen = false
  let openGeneration = 0
  let disposed = false
  setWindowOwnershipReader(reader)

  const invoke = (call: BackendWindowHostCoreCall): Promise<unknown> =>
    call.call === 'quitFreeze'
      ? deps.backend.callRuntimeControl(runtime.BACKEND_RUNTIME_WINDOW_QUIT_METHOD, call.args)
      : deps.backend.callRuntimeControl(runtime.BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD, {
          channel: BACKEND_WINDOW_HOST_CORE_CHANNEL,
          senderId: 0,
          args: [call]
        })
  let connected = false
  let quitSync: Promise<unknown> | undefined
  let retryQuitSync: NodeJS.Timeout | undefined
  const clearQuitSync = (): void => {
    quitSync = undefined
    clearTimeout(retryQuitSync)
  }
  const sendQuitFreeze = (retryMs = 250): void => {
    clearQuitSync()
    if (!connected || disposed) {
      return
    }
    const pending = invoke({ call: 'quitFreeze', args: { frozen: quitFrozen, openGeneration } })
    quitSync = pending
    // A full control channel can refuse the thaw. Retry only the latest state for this connection.
    void pending.catch(() => {
      if (quitSync === pending) {
        retryQuitSync = setTimeout(() => sendQuitFreeze(Math.min(5000, retryMs * 2)), retryMs)
        retryQuitSync.unref()
      }
    })
  }
  let hostRef: DesktopWindowHost | null = null
  let menuSourceRef: BackendWindowMenuSource | null = null
  const restoreController = createBackendWindowHostRestore({
    invoke,
    isQuitting: deps.isQuitting,
    clearStaleReaderIfNeeded: () => {
      if (reader.hasNonMainOwners()) {
        const empty = EMPTY_WINDOW_OWNERSHIP_LOOKUP.snapshot
        reader.update(empty)
        hostRef?.windows.broadcastChanged(empty)
      }
      menuSourceRef?.clear()
    },
    onConnectedSync: (newBackend) => {
      if (newBackend && !quitFrozen) {
        openGeneration = 0
      } else if (quitFrozen || openGeneration > 0) {
        sendQuitFreeze()
      }
    }
  })

  const core: DesktopWindowOwnershipCore = {
    ownerOf: (ws) => reader.ownerOf(ws),
    ownerOfTab: (ws, tabId) => reader.groups.ownerOfTab(ws, tabId),
    hasNonMainOwners: () => reader.hasNonMainOwners(),
    isWindowClosing: (k) => closing.has(k),
    claimsSnapshot: async () => {
      const raw = await invoke({ call: 'snapshot' }).catch(() => null)
      const parsed = WindowOwnershipSnapshotSchema.safeParse(raw)
      if (parsed.success) {
        reader.update(parsed.data)
        return parsed.data
      }
      return reader.claimsSnapshot()
    },
    listOtherWindowTabs: async (askingWindowKey) => {
      const res = await invoke({ call: 'otherWindowTabs', args: { askingWindowKey } }).catch(
        () => []
      )
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: backend windowHost:core returns OtherWindowTabOverview[].
      return Array.isArray(res) ? (res as readonly OtherWindowTabOverview[]) : []
    },
    handleWindowClosing: async (windowKey, bounds) => {
      if (closing.has(windowKey)) {
        return false
      }
      closing.add(windowKey)
      try {
        return (await invoke({ call: 'closing', args: { windowKey, bounds } })) === true
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'runtime_error') {
          throw error
        }
        return true // Backend unavailable: destroy so secondary windows never stick open.
      } finally {
        closing.delete(windowKey)
      }
    },
    handleWindowUnregistered: () => {},
    handleWindowRendererGone: (windowKey, expectedRendererId) => {
      if (!disposed) {
        void invoke({
          call: 'rendererGone',
          args: { windowKey, rendererId: expectedRendererId ?? null }
        }).catch(() => {})
      }
    },
    waitForOwnershipSettled: async () => {
      await invoke({ call: 'settled' }).catch(() => {})
    },
    waitUntilWindowReady: async (windowKey, timeoutMs) =>
      (await invoke({ call: 'waitReady', args: { windowKey, timeoutMs } }).catch(() => false)) ===
      true,
    deliverLateHeldInput: (ptyId, segments, allowedWorkspaces, rendererId) => {
      if (rendererId === undefined) {
        settleHeldPtyInput(segments, false)
        return
      }
      const args = {
        ptyId,
        segments: strip(segments),
        allowedWorkspaces: [...allowedWorkspaces],
        rendererId
      }
      void invoke({ call: 'lateHeldInput', args }).catch(() => settleHeldPtyInput(segments, false))
    },
    restoredWindow: (windowKey) => restoreController.restoredWindow(windowKey)
  }

  const host = createDesktopWindowHost({ ...deps, core })
  hostRef = host
  const menuSource = createBackendWindowMenuSource({ reader, host, invoke })
  menuSourceRef = menuSource
  const { windows: w, persistence: p } = host

  const handleAction = async (a: BackendWindowHostAction): Promise<unknown> => {
    if (disposed) {
      return null
    }
    if (a.type === 'open') {
      if (
        quitFrozen ||
        deps.isQuitting() ||
        (a.openGeneration !== undefined && a.openGeneration !== openGeneration) ||
        !w.openWindow(a.request, a.title)
      ) {
        return { ok: false }
      }
      const row = windowTableRowOf(appWindowByKey(a.request.windowKey))
      return row ? { ok: true, row } : { ok: true }
    }
    if (a.type === 'openMain') {
      return (await w.openMainWindow?.()) === true
    }
    if (a.type === 'release') {
      const rendererId = w.getRendererId?.(a.windowKey) ?? null
      const res =
        rendererId === null ? null : await w.requestRelease(a.windowKey, a.request, a.timeoutMs)
      if (!res || rendererId === null) {
        return null
      }
      const pairs = Object.entries(res.heldInput).map(([id, segs]) => [id, strip(segs)])
      const response = {
        transferId: res.transferId,
        heldInput: Object.fromEntries(pairs),
        ...(res.flushIncomplete ? { flushIncomplete: true } : {})
      }
      return { rendererId, response }
    }
    if (a.type === 'heldInputSettled') {
      const wc = webContents.fromId(a.rendererId)
      if (wc && !wc.isDestroyed()) {
        try {
          wc.send(OWNERSHIP_HELD_INPUT_SETTLED_CHANNEL, { ackId: a.ackId, accepted: a.accepted })
        } catch {}
      }
    } else if (a.type === 'changed') {
      reader.update(a.snapshot)
      w.broadcastChanged(a.snapshot)
    } else if (a.type === 'titles') {
      menuSource.applyTitles(a.titles, a.needsYou)
    } else if (a.type === 'payload') {
      const opts = a.parentWindowKey ? { parentWindowKey: a.parentWindowKey } : undefined
      if (a.payload) {
        p.setWindowPayload(a.windowKey, a.payload, opts)
      } else {
        p.clearWindowPayload(a.windowKey)
      }
    } else {
      const dispatch = {
        focus: () => a.type === 'focus' && w.focusWindow(a.windowKey, a.mode),
        destroy: () => a.type === 'destroy' && w.destroyWindow(a.windowKey),
        close: () => a.type === 'close' && w.closeWindow(a.windowKey),
        releaseAborted: () =>
          a.type === 'releaseAborted' && w.notifyReleaseAborted(a.windowKey, a.transferId),
        moved: () => a.type === 'moved' && w.sendMoved(a.windowKey, a.notice),
        moveFailed: () => a.type === 'moveFailed' && w.sendMoveFailed(a.windowKey, a.notice),
        botMoves: () => a.type === 'botMoves' && w.onBotMovesCommitted?.(a.moves)
      }
      dispatch[a.type]()
    }
    return null
  }

  setDesktopWindowHostActionHandler(handleAction)
  setBackendWindowOwnershipQuitHandler({
    freezeForQuit() {
      if (!quitFrozen) {
        quitFrozen = true
        openGeneration++
        sendQuitFreeze()
      }
    },
    resumeAfterQuitAborted() {
      if (quitFrozen) {
        quitFrozen = false
        sendQuitFreeze()
        restoreController.resumeAfterQuitAborted()
      }
    }
  })
  return {
    host,
    reader,
    handleAction,
    restoreStartupWindows: (primaryWindow, windowListReady) =>
      restoreController.restoreStartupWindows(primaryWindow, windowListReady),
    onBackendConnectionChanged(nextConnected, incarnation) {
      clearQuitSync()
      connected = nextConnected
      restoreController.onBackendConnectionChanged(connected, incarnation)
    },
    dispose(): void {
      if (!disposed) {
        disposed = true
        clearQuitSync()
        quitFrozen = false
        setBackendWindowOwnershipQuitHandler(null)
        setDesktopWindowHostActionHandler(null)
        setWindowOwnershipReader(null)
        closing.clear()
        menuSource.dispose()
        restoreController.dispose()
        host.dispose()
      }
    }
  }
}
