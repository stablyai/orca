import { webContents, type BrowserWindow } from 'electron'
import { BACKEND_RUNTIME_CONTROL_INVOKE_METHOD } from '../../../shared/backend/backend-control-lane'
import {
  BACKEND_WINDOW_HOST_CORE_CHANNEL,
  WindowOwnershipSnapshotSchema,
  type BackendWindowRestore,
  type BackendWindowHostAction,
  type BackendWindowHostCoreCall
} from '../../../shared/backend/backend-window-host-contract'
import {
  OWNERSHIP_HELD_INPUT_SETTLED_CHANNEL,
  type OtherWindowTabOverview
} from '../../../shared/window-ownership/window-ownership-contracts'
import type { WorkspaceIdentity } from '../../../shared/window-ownership/window-claims'
import { EMPTY_WINDOW_OWNERSHIP_LOOKUP } from '../../../shared/window-ownership/window-ownership-lookup'
import {
  createWindowOwnershipSnapshotReader,
  type WindowOwnershipSnapshotReader
} from '../../../shared/window-ownership/window-ownership-snapshot-reader'
import { settleHeldPtyInput } from '../../runtime/terminal/pty/pty-window-holder-bridge'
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
import {
  createBackendReleaseTracker,
  serializeHeldInputSegments
} from './ownership-release-response-parser'
import { setBackendWindowOwnershipQuitHandler } from './window-ownership-quit'

export type BackendWindowHostBridgeDeps = Omit<DesktopWindowHostDeps, 'core'> & {
  readonly backend: BackendRuntimeControlClient
  readonly onWindowUnregistered?: (windowKey: string) => void
}
export type BackendWindowHostBridge = {
  readWindowRestore(): BackendWindowRestore | undefined
  readonly host: DesktopWindowHost
  readonly reader: WindowOwnershipSnapshotReader
  handleAction(action: BackendWindowHostAction, signal?: AbortSignal): Promise<unknown>
  restoreStartupWindows(
    primaryWindow: BrowserWindow,
    windowListReady: Promise<readonly PersistedWindowRecord[]>
  ): Promise<void>
  onBackendConnectionChanged(connected: boolean, incarnation?: string | null): void
  dispose(): void
}

/** Main-side window-ownership bridge for backend mode. */
export function createBackendWindowHostBridge(
  deps: BackendWindowHostBridgeDeps
): BackendWindowHostBridge {
  const reader = createWindowOwnershipSnapshotReader()
  const closing = new Set<string>()
  let transferring: ReadonlySet<WorkspaceIdentity> = new Set()
  let quitFrozen = false
  let disposed = false
  setWindowOwnershipReader(reader)

  const invoke = (call: BackendWindowHostCoreCall): Promise<unknown> =>
    deps.backend.callRuntimeControl(BACKEND_RUNTIME_CONTROL_INVOKE_METHOD, {
      channel: BACKEND_WINDOW_HOST_CORE_CHANNEL,
      senderId: 0,
      args: [call]
    })
  const sendQuitFreeze = (frozen: boolean): void => {
    if (!disposed) {
      void invoke({ call: 'quitFreeze', args: { frozen } }).catch(() => {})
    }
  }
  let hostRef: DesktopWindowHost | null = null
  let menuSourceRef: BackendWindowMenuSource | null = null
  const restoreController = createBackendWindowHostRestore({
    invoke,
    isQuitting: deps.isQuitting,
    readOwners: () => reader.claimsSnapshot().ownerByWorkspace,
    clearStaleReaderIfNeeded: () => {
      if (reader.hasNonMainOwners()) {
        const empty = EMPTY_WINDOW_OWNERSHIP_LOOKUP.snapshot
        reader.update(empty)
        hostRef?.windows.broadcastChanged(empty)
      }
      menuSourceRef?.clear()
    },
    onConnectedSync: () => {
      if (quitFrozen) {
        sendQuitFreeze(true)
      }
    }
  })

  const core: DesktopWindowOwnershipCore = {
    ownerOf: (ws) => reader.ownerOf(ws),
    ownerOfTab: (ws, tabId) => reader.groups.ownerOfTab(ws, tabId),
    hasNonMainOwners: () => reader.hasNonMainOwners(),
    isWindowClosing: (k) => closing.has(k),
    isTransferring: (ws) => transferring.has(ws),
    currentClaimsSnapshot: () => reader.claimsSnapshot(),
    claimsSnapshot: async () => {
      const raw = await invoke({ call: 'snapshot' }).catch(() => null)
      const parsed = WindowOwnershipSnapshotSchema.safeParse(raw)
      if (parsed.success) {
        reader.update(parsed.data)
        return parsed.data
      }
      return reader.claimsSnapshot()
    },
    listOtherWindowTabs: async (askingWindowKey, alsoIn) => {
      // A failed lookup rejects: an empty list would say that no window holds unsaved text.
      const res = await invoke({ call: 'otherWindowTabs', args: { askingWindowKey, alsoIn } })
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
    handleWindowUnregistered: (windowKey) => {
      deps.onWindowUnregistered?.(windowKey)
    },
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
        segments: serializeHeldInputSegments(segments),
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
  const releases = createBackendReleaseTracker(w)

  const handleAction = async (
    a: BackendWindowHostAction,
    signal?: AbortSignal
  ): Promise<unknown> => {
    if (disposed || signal?.aborted) {
      return null
    }
    if (a.type === 'open') {
      if (!w.openWindow(a.request, a.title)) {
        return { ok: false }
      }
      const row = windowTableRowOf(appWindowByKey(a.request.windowKey))
      return row ? { ok: true, row } : { ok: true }
    }
    if (a.type === 'openMain') {
      return (await w.openMainWindow?.({ inBackground: a.inBackground })) === true
    }
    if (a.type === 'release') {
      return releases.release(a.windowKey, a.request, a.timeoutMs, signal)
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
    } else if (a.type === 'transfers') {
      transferring = new Set(a.workspaces)
      if (a.workspaces.length === 0) {
        releases.clear()
      }
    } else if (a.type === 'titles') {
      menuSource.applyTitles(a.titles, a.needsYou)
    } else if (a.type === 'payload') {
      const opts =
        a.parentWindowKey !== undefined || a.kind
          ? {
              ...(a.parentWindowKey !== undefined
                ? { parentWindowKey: a.parentWindowKey ?? undefined }
                : {}),
              ...(a.kind ? { kind: a.kind } : {})
            }
          : undefined
      if (a.payload) {
        p.setWindowPayload(a.windowKey, a.payload, opts)
      } else {
        p.clearWindowPayload(a.windowKey)
      }
    } else {
      const dispatch = {
        focus: () => a.type === 'focus' && w.focusWindow(a.windowKey, a.mode),
        selectWorkspace: () =>
          a.type === 'selectWorkspace' &&
          w.selectWorkspace?.(a.windowKey, a.ref, {
            providesInitialSurface: a.providesInitialSurface,
            tabId: a.tabId,
            leafId: a.leafId
          }),
        destroy: () => a.type === 'destroy' && w.destroyWindow(a.windowKey),
        close: () => a.type === 'close' && w.closeWindow(a.windowKey),
        releaseAborted: () =>
          a.type === 'releaseAborted' && releases.abort(a.windowKey, a.transferId),
        moved: () => a.type === 'moved' && w.sendMoved(a.windowKey, a.notice),
        moveFailed: () => a.type === 'moveFailed' && w.sendMoveFailed(a.windowKey, a.notice)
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
        sendQuitFreeze(true)
      }
    },
    resumeAfterQuitAborted() {
      if (quitFrozen) {
        quitFrozen = false
        sendQuitFreeze(false)
        restoreController.resumeAfterQuitAborted()
      }
    }
  })
  return {
    host,
    reader,
    handleAction,
    readWindowRestore: restoreController.readWindowRestore,
    restoreStartupWindows: (primaryWindow, windowListReady) =>
      restoreController.restoreStartupWindows(primaryWindow, windowListReady),
    onBackendConnectionChanged: (connected, incarnation) => {
      if (!connected) {
        // A backend that stopped mid-move never says that it ended.
        transferring = new Set()
        releases.abortAll()
      }
      restoreController.onBackendConnectionChanged(connected, incarnation)
    },
    dispose(): void {
      if (!disposed) {
        disposed = true
        quitFrozen = false
        setBackendWindowOwnershipQuitHandler(null)
        setDesktopWindowHostActionHandler(null)
        setWindowOwnershipReader(null)
        closing.clear()
        releases.clear()
        menuSource.dispose()
        restoreController.dispose()
        host.dispose()
      }
    }
  }
}
