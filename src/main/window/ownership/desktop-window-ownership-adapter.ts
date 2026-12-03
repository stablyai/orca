import type { BrowserWindow } from 'electron'
import { MAIN_WINDOW_KEY } from '../../../shared/window-ownership/window-claims'
import type { WindowBoundsRect } from '../../../shared/window-ownership/window-ownership-contracts'
import type { NativeSettingsProjection } from '../../core-desktop/native-settings-projection'
import { clearPtyWindowHolder, movePtyToWindow } from '../../ipc/pty/delivery/pty-window-holder'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { setWindowOwnershipReader } from '../../runtime/window-ownership/window-ownership-reader'
import {
  isBackgroundLaunch,
  showWindowWithoutStealingFocus
} from '../activation/foreground-activation-policy'
import { openAppWindow } from '../app-window-factory'
import { appWindowByKey, fullAppWindows, onAppWindowsChanged } from '../app-window-registry'
import { ownerWindow, sendToAllFullWindows } from '../app-window-routing'
import { setWorkspaceOwnerWindowResolver } from '../workspace-window-owner'
import { appWindowList } from '../window-list/app-window-list-coordinator'
import { minimumSizeForAppWindowKind } from '../window-list/window-list-types'
import { installDesktopWindowOwnershipIpc } from './desktop-window-ownership-ipc'
import { waitUntilDesktopWindowReady } from './desktop-window-readiness'
import { registerDesktopWindowOwnershipRestore } from './desktop-window-ownership-restore'
import { openRegisteredMainWindow } from './workspace-selection'

const DEFAULT_SECONDARY_SIZE: Record<'project' | 'workspace', { width: number; height: number }> = {
  project: { width: 1200, height: 800 },
  workspace: { width: 1000, height: 720 }
}

export type DesktopWindowOwnershipAdapterDeps = {
  readonly runtime: OrcaRuntimeService
  readonly nativeSettings: NativeSettingsProjection | null
  readonly isQuitting: () => boolean
}

export type DesktopWindowOwnershipAdapter = {
  dispose(): void
}

function safeBoundsOf(window: BrowserWindow): WindowBoundsRect | null {
  if (window.isDestroyed()) {
    return null
  }
  try {
    const rect =
      typeof window.getNormalBounds === 'function' ? window.getNormalBounds() : window.getBounds()
    return { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
  } catch {
    return null
  }
}

export function installDesktopWindowOwnershipAdapter(
  deps: DesktopWindowOwnershipAdapterDeps
): DesktopWindowOwnershipAdapter {
  const { runtime, nativeSettings, isQuitting } = deps
  const bypassCloseKeys = new Set<string>()
  const wiredCloseWindows = new WeakSet<BrowserWindow>()

  const installSecondaryCloseInterceptor = (windowKey: string, window: BrowserWindow): void => {
    if (wiredCloseWindows.has(window)) {
      return
    }
    wiredCloseWindows.add(window)
    window.on('close', (event) => {
      if (bypassCloseKeys.has(windowKey) || isQuitting()) {
        return
      }
      // Prevent default once so quiesce can flush drafts before destroying the window (§6.1).
      event.preventDefault()
      bypassCloseKeys.add(windowKey)
      const bounds = safeBoundsOf(window)
      void runtime.windowOwnership
        .handleWindowClosing(windowKey, bounds)
        .catch((error: unknown) => {
          console.warn(`[window-ownership] close transfer failed for "${windowKey}":`, error)
        })
        .finally(() => {
          if (!window.isDestroyed()) {
            window.destroy()
          }
          bypassCloseKeys.delete(windowKey)
        })
    })
  }

  const openSecondaryFullWindow = (params: {
    readonly kind: 'project' | 'workspace'
    readonly windowKey: string
    readonly bounds?: WindowBoundsRect | null
    readonly maximized?: boolean
    readonly fullScreen?: boolean
    readonly showOnReady: boolean
  }): BrowserWindow => {
    const minimum = minimumSizeForAppWindowKind(params.kind)
    const defaults = DEFAULT_SECONDARY_SIZE[params.kind]
    const win = openAppWindow({
      kind: params.kind,
      windowKey: params.windowKey,
      html: 'index.html',
      restore: 'window-list',
      title: () => 'Orca',
      size: {
        width: defaults.width,
        height: defaults.height,
        minWidth: minimum.minWidth,
        minHeight: minimum.minHeight
      },
      initialBounds: params.bounds ?? null,
      initialMaximized: params.maximized,
      initialFullScreen: params.fullScreen,
      showOnReady: params.showOnReady,
      nativeSettings
    })
    installSecondaryCloseInterceptor(params.windowKey, win)
    return win
  }

  const movePtyToOwnerKey = (
    ptyId: string,
    targetWindowKey: string,
    heldInput?: string
  ): boolean => {
    if (targetWindowKey === MAIN_WINDOW_KEY) {
      const mainEntry = appWindowByKey(MAIN_WINDOW_KEY)
      if (!mainEntry) {
        // Main is closed (§6.2): detach from source, drain heldInput, and leave unheld until main reopens.
        return movePtyToWindow(ptyId, null, {
          ...(heldInput ? { heldInput } : {}),
          allowUnheldFallback: true
        })
      }
      return movePtyToWindow(ptyId, mainEntry.window, heldInput ? { heldInput } : undefined)
    }
    const targetEntry = appWindowByKey(targetWindowKey)
    if (!targetEntry) {
      return false
    }
    return movePtyToWindow(ptyId, targetEntry.window, heldInput ? { heldInput } : undefined)
  }

  const ipc = installDesktopWindowOwnershipIpc({
    runtime,
    onLateHeldInput: (ptyId, text, allowedWorkspaces) => {
      const ws = runtime.windowOwnership.workspaceOfPty(ptyId)
      if (!ws || !allowedWorkspaces.has(ws)) {
        return
      }
      const ownerKey = runtime.windowOwnership.ownerOf(ws)
      movePtyToOwnerKey(ptyId, ownerKey, text)
    }
  })

  runtime.windowOwnership.setPorts({
    windows: {
      isLive: (windowKey) => appWindowByKey(windowKey) !== null,
      isReady: (windowKey) =>
        appWindowByKey(windowKey) !== null && runtime.hasLayoutSubscription(windowKey),
      openMainWindow: async () => {
        try {
          return await openRegisteredMainWindow()
        } catch (error) {
          console.warn('[window-ownership] Failed to reopen main window:', error)
          return false
        }
      },
      openWindow: (request) => {
        try {
          openSecondaryFullWindow({
            kind: request.kind,
            windowKey: request.windowKey,
            bounds: request.bounds,
            showOnReady: false
          })
          return true
        } catch (error) {
          console.warn(`[window-ownership] Failed to open ${request.kind} window:`, error)
          return false
        }
      },
      waitUntilReady: (windowKey, timeoutMs) =>
        waitUntilDesktopWindowReady(runtime, windowKey, timeoutMs),
      destroyWindow: (windowKey) => {
        const entry = appWindowByKey(windowKey)
        if (!entry) {
          return
        }
        bypassCloseKeys.add(windowKey)
        try {
          entry.window.destroy()
        } finally {
          bypassCloseKeys.delete(windowKey)
        }
      },
      closeWindow: (windowKey) => {
        const entry = appWindowByKey(windowKey)
        if (!entry) {
          return
        }
        // Quiesce already flushed drafts before commit; destroy directly so no unload prompt can trap a released pop-out.
        bypassCloseKeys.add(windowKey)
        try {
          if (!entry.window.isDestroyed()) {
            entry.window.destroy()
          }
        } finally {
          bypassCloseKeys.delete(windowKey)
        }
      },
      focusWindow: (windowKey, mode) => {
        const entry = appWindowByKey(windowKey)
        if (!entry) {
          return false
        }
        const win = entry.window
        if (win.isMinimized()) {
          win.restore()
        }
        if (isBackgroundLaunch()) {
          return true
        }
        if (mode === 'focus') {
          win.show()
          win.focus()
        } else {
          showWindowWithoutStealingFocus(win)
        }
        return true
      },
      requestRelease: ipc.requestWindowRelease,
      notifyReleaseAborted: (windowKey, transferId) => {
        const entry = appWindowByKey(windowKey)
        if (!entry) {
          return
        }
        try {
          entry.window.webContents.send('ownership:releaseAborted', { transferId })
        } catch {
          // Disposing window needs no abort notice.
        }
      },
      broadcastChanged: (snapshot) => {
        sendToAllFullWindows('ownership:changed', snapshot)
      },
      sendMoved: (windowKey, notice) => {
        const entry = appWindowByKey(windowKey)
        if (!entry) {
          return
        }
        try {
          entry.window.webContents.send('ownership:moved', notice)
        } catch {
          // Ignore send to closing window.
        }
      },
      sendMoveFailed: (windowKey, notice) => {
        const entry = appWindowByKey(windowKey)
        if (!entry) {
          return
        }
        try {
          entry.window.webContents.send('ownership:moveFailed', notice)
        } catch {
          // Ignore send to closing window.
        }
      },
      getBounds: (windowKey) => {
        const entry = appWindowByKey(windowKey)
        return entry ? safeBoundsOf(entry.window) : null
      },
      listRegisteredWindowKeys: () => fullAppWindows().map((entry) => entry.windowKey)
    },
    ptys: {
      movePtyToWindow: (ptyId, targetWindowKey, heldInput) =>
        movePtyToOwnerKey(ptyId, targetWindowKey, heldInput),
      bindPtyToWindow: (ptyId, ownerWindowKey) => {
        // Route main rebinds through movePtyToWindow too so prior secondary holders detach cleanly (F9).
        movePtyToOwnerKey(ptyId, ownerWindowKey)
      },
      clearPtyHolder: (ptyId) => {
        clearPtyWindowHolder(ptyId)
      }
    },
    persistence: {
      setWindowPayload: (windowKey, payload, options) => {
        appWindowList.setWindowPayload(windowKey, payload, options)
      },
      clearWindowPayload: (windowKey) => {
        appWindowList.setWindowPayload(windowKey, undefined)
      }
    }
  })

  // Wire live ownership into O1d's reader adapter and M1's reveal-routing resolver (final once installed).
  setWindowOwnershipReader(runtime.windowOwnership)
  setWorkspaceOwnerWindowResolver((worktreeId) =>
    ownerWindow(runtime.resolveWorkspaceIdentity(worktreeId))
  )

  // Register P4 restore filter and stage-1 openers BEFORE restoreSecondaryWindowsAfterPrimary (§6.5 step 5).
  const unregisterRestore = registerDesktopWindowOwnershipRestore({
    ownership: runtime.windowOwnership,
    openSecondaryWindow: openSecondaryFullWindow
  })

  const unsubscribeRegistry = onAppWindowsChanged((event) => {
    if (event.type === 'unregistered' && event.entry.trust === 'full') {
      if (event.entry.windowKey !== MAIN_WINDOW_KEY) {
        void runtime.windowOwnership.handleWindowUnregistered(event.entry.windowKey)
      }
    }
  })

  return {
    dispose: () => {
      setWorkspaceOwnerWindowResolver(null)
      setWindowOwnershipReader(null)
      ipc.dispose()
      unregisterRestore()
      unsubscribeRegistry()
    }
  }
}
