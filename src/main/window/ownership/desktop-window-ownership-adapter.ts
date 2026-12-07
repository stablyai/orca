import { MAIN_WINDOW_KEY } from '../../../shared/window-ownership/window-claims'
import {
  pickWindowChromeLayoutUIState,
  snapshotWindowChromeUIState
} from '../../../shared/ui-chrome/window-chrome-ui-state'
import type { NativeSettingsProjection } from '../../core-desktop/native-settings-projection'
import { translateMain } from '../../i18n/main-i18n'
import { clearPtyWindowHolder, movePtyToWindow } from '../../ipc/pty/delivery/pty-window-holder'
import { scheduleRebuildAppMenu } from '../../menu/app-menu-rebuild-scheduler'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  isBackgroundLaunch,
  showWindowWithoutStealingFocus
} from '../activation/foreground-activation-policy'
import {
  appWindowByKey,
  focusedFullWindow,
  fullAppWindows,
  onAppWindowsChanged
} from '../app-window-registry'
import { ownerWindow, sendToAllFullWindows } from '../app-window-routing'
import { setWorkspaceOwnerWindowResolver } from '../workspace-window-owner'
import { appWindowList } from '../window-list/app-window-list-coordinator'
import { minimumSizeForAppWindowKind } from '../window-list/window-list-types'
import { installDesktopWindowOwnershipIpc } from './desktop-window-ownership-ipc'
import { installDesktopWindowRehydrationLifecycle } from './desktop-window-rehydration-lifecycle'
import { waitUntilDesktopWindowReady } from './desktop-window-readiness'
import { registerDesktopWindowOwnershipRestore } from './desktop-window-ownership-restore'
import { createSecondaryFullWindowOpener, safeWindowBoundsOf } from './secondary-full-window-opener'
import {
  DEFAULT_SECONDARY_WINDOW_SIZE,
  resolveDisplayWorkAreaForBounds,
  resolveInitialSecondaryWindowBounds,
  resolveInitialSecondaryWindowChromeUI
} from './secondary-window-initial-bounds'
import { openMainWindowIfAvailable } from './workspace-selection'
import { installWindowTitleStatusSync } from '../window-title-status'

export type DesktopWindowOwnershipAdapterDeps = {
  readonly runtime: OrcaRuntimeService
  readonly nativeSettings: NativeSettingsProjection | null
  readonly isQuitting: () => boolean
}

export type DesktopWindowOwnershipAdapter = {
  dispose(): void
}

export function installDesktopWindowOwnershipAdapter(
  deps: DesktopWindowOwnershipAdapterDeps
): DesktopWindowOwnershipAdapter {
  const { runtime, nativeSettings, isQuitting } = deps
  const bypassCloseKeys = new Set<string>()
  const openSecondaryFullWindow = createSecondaryFullWindowOpener({
    runtime,
    nativeSettings,
    isQuitting,
    bypassCloseKeys
  })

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
      const ownerKey = runtime.windowOwnership.groups.ownerOfPty(ptyId) ?? MAIN_WINDOW_KEY
      movePtyToOwnerKey(ptyId, ownerKey, text)
    }
  })

  runtime.windowOwnership.setPorts({
    windows: {
      isLive: (windowKey) => appWindowByKey(windowKey) !== null,
      isReady: (windowKey) =>
        appWindowByKey(windowKey) !== null && runtime.hasLayoutSubscription(windowKey),
      isFocused: (windowKey) => {
        const entry = appWindowByKey(windowKey)
        return entry ? entry.window.isFocused() : false
      },
      openMainWindow: async () => {
        try {
          return await openMainWindowIfAvailable()
        } catch (error) {
          console.warn('[window-ownership] Failed to reopen main window:', error)
          return false
        }
      },
      translateLabel: (key) =>
        key === 'mainWindow'
          ? translateMain('menu.mainWindow', 'Main Window')
          : translateMain('sidebar.windowMenu.floatingTerminal', 'Floating Terminal'),
      openWindow: (request) => {
        try {
          const baseUI = nativeSettings
            ? { ...snapshotWindowChromeUIState(nativeSettings.getUI()), collapsedGroups: [] }
            : { collapsedGroups: [] }
          const sourceWindow = focusedFullWindow() ?? appWindowByKey(MAIN_WINDOW_KEY)
          // Filter state always starts from main's values; only frame chrome inherits from a secondary source window.
          const sourceChromeUI =
            sourceWindow && sourceWindow.windowKey !== MAIN_WINDOW_KEY
              ? pickWindowChromeLayoutUIState(appWindowList.ui.get(sourceWindow.windowKey))
              : undefined
          const sourceBounds = sourceWindow ? safeWindowBoundsOf(sourceWindow.window) : null
          const resolvedBounds = resolveInitialSecondaryWindowBounds({
            requestedBounds: request.bounds,
            sourceBounds,
            minimum: minimumSizeForAppWindowKind(request.kind),
            workArea: resolveDisplayWorkAreaForBounds(sourceBounds)
          })
          const initialWidth =
            resolvedBounds?.width ?? DEFAULT_SECONDARY_WINDOW_SIZE[request.kind].width
          appWindowList.ui.seed(
            request.windowKey,
            resolveInitialSecondaryWindowChromeUI({ ...baseUI, ...sourceChromeUI }, initialWidth)
          )
          const label = runtime.windowOwnership.describeClaimsTitle(
            request.claims ?? [request.primaryClaim]
          )
          openSecondaryFullWindow({
            kind: request.kind,
            windowKey: request.windowKey,
            title: label,
            bounds: resolvedBounds,
            showOnReady: false
          })
          return true
        } catch (error) {
          appWindowList.ui.clear(request.windowKey)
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
          // Stays hidden in windowless/background launches; maps inactive on explicit headful displays (e.g. CI Xvfb).
          showWindowWithoutStealingFocus(win)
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
        return entry ? safeWindowBoundsOf(entry.window) : null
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

  // Wire M1's reveal-routing resolver; WindowOwnershipReader is wired once at runtime creation (H4).
  // R4: a bound PTY in a split workspace reveals in the window drawing its tab.
  setWorkspaceOwnerWindowResolver((worktreeId, ptyId) => {
    const ptyOwner = ptyId ? runtime.windowOwnership.groups.ownerOfPty(ptyId) : undefined
    return ptyOwner
      ? appWindowByKey(ptyOwner)
      : ownerWindow(runtime.resolveWorkspaceIdentity(worktreeId))
  })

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

  const unsubscribeOwnershipState = runtime.windowOwnership.onStateChanged(() => {
    scheduleRebuildAppMenu()
  })
  const unsubscribeBotsWritten = runtime.onBotsWritten(() => {
    if (runtime.windowOwnership.hasSecondaryClaims()) {
      scheduleRebuildAppMenu()
    }
  })
  const rehydrationLifecycle = installDesktopWindowRehydrationLifecycle(
    runtime.windowOwnership.runtimeRehydration
  )
  const windowTitleStatus = installWindowTitleStatusSync(runtime)
  scheduleRebuildAppMenu()

  return {
    dispose: () => {
      windowTitleStatus.dispose()
      rehydrationLifecycle.dispose()
      unsubscribeBotsWritten()
      unsubscribeOwnershipState()
      setWorkspaceOwnerWindowResolver(null)
      ipc.dispose()
      unregisterRestore()
      unsubscribeRegistry()
    }
  }
}
