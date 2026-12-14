import type { KeybindingOverrides } from '../../../shared/keybindings/types'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf
} from '../../../shared/window-ownership/window-claims'
import type { NativeSettingsProjection } from '../../core-desktop/native-settings-projection'
import { translateMain } from '../../i18n/main-i18n'
import {
  clearPtyWindowHolder,
  movePtyToWindow,
  settleHeldPtyInput,
  type MainHeldPtyInputSegment
} from '../../ipc/pty/delivery/pty-window-holder'
import { scheduleRebuildAppMenu } from '../../menu/app-menu-rebuild-scheduler'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  appWindowByKey,
  fullAppWindows,
  isAppWindowRendererCrashed,
  onAppWindowsChanged
} from '../app-window-registry'
import { ownerWindow, sendToAllFullWindows } from '../app-window-routing'
import { setWorkspaceOwnerWindowResolver } from '../workspace-window-owner'
import { appWindowList } from '../window-list/app-window-list-coordinator'
import { installDesktopWindowOwnershipIpc } from './desktop-window-ownership-ipc'
import { carryOverMovedBotFolds, notifyLiveSecondaryWindowUI } from './bot-fold-carryover-sync'
import { installDesktopWindowRehydrationLifecycle } from './desktop-window-rehydration-lifecycle'
import { waitUntilDesktopWindowReady } from './desktop-window-readiness'
import { registerDesktopWindowOwnershipRestore } from './desktop-window-ownership-restore'
import {
  createSecondaryFullWindowOpener,
  safeWindowBoundsOf,
  seedAndResolveNewSecondaryWindowBounds
} from './secondary-full-window-opener'
import {
  createSecondaryWindowCrashWatcher,
  focusRegisteredDesktopWindow
} from './secondary-window-crash-recovery'
import { openMainWindowIfAvailable } from './workspace-selection'
import { installWindowTitleStatusSync } from '../window-title-status'

export type DesktopWindowOwnershipAdapterDeps = {
  readonly runtime: OrcaRuntimeService
  readonly nativeSettings: NativeSettingsProjection | null
  readonly isQuitting: () => boolean
  readonly onQuitAborted?: () => void
  readonly getKeybindings?: () => KeybindingOverrides | undefined
}

export type DesktopWindowOwnershipAdapter = {
  dispose(): void
}

export function installDesktopWindowOwnershipAdapter(
  deps: DesktopWindowOwnershipAdapterDeps
): DesktopWindowOwnershipAdapter {
  const { runtime, nativeSettings, isQuitting, onQuitAborted, getKeybindings } = deps
  const bypassCloseKeys = new Set<string>()
  const openSecondaryFullWindow = createSecondaryFullWindowOpener({
    runtime,
    nativeSettings,
    isQuitting,
    onQuitAborted,
    bypassCloseKeys,
    getKeybindings
  })

  const sendToWindow = (windowKey: string, channel: string, payload: unknown): void => {
    const entry = appWindowByKey(windowKey)
    if (!entry) {
      return
    }
    try {
      entry.window.webContents.send(channel, payload)
    } catch {
      // Ignore send to a closing or disposing window.
    }
  }

  const movePtyToOwnerKey = (
    ptyId: string,
    targetWindowKey: string,
    heldInput?: readonly MainHeldPtyInputSegment[]
  ): boolean => {
    const opts = heldInput && heldInput.length > 0 ? { heldInput } : undefined
    if (targetWindowKey === MAIN_WINDOW_KEY) {
      const mainEntry = appWindowByKey(MAIN_WINDOW_KEY)
      return mainEntry
        ? movePtyToWindow(ptyId, mainEntry.window, opts)
        : movePtyToWindow(ptyId, null, { ...opts, allowUnheldFallback: true })
    }
    const targetEntry = appWindowByKey(targetWindowKey)
    return targetEntry ? movePtyToWindow(ptyId, targetEntry.window, opts) : false
  }

  const ipc = installDesktopWindowOwnershipIpc({
    runtime,
    onLateHeldInput: (ptyId, segments, allowedWorkspaces) => {
      const ws = runtime.windowOwnership.workspaceOfPty(ptyId)
      if (!ws || !allowedWorkspaces.has(ws)) {
        settleHeldPtyInput(segments, false)
        return
      }
      const ownerKey = runtime.windowOwnership.groups.ownerOfPty(ptyId) ?? MAIN_WINDOW_KEY
      if (!movePtyToOwnerKey(ptyId, ownerKey, segments)) {
        settleHeldPtyInput(segments, false)
      }
    }
  })

  runtime.windowOwnership.setPorts({
    windows: {
      isLive: (windowKey) => {
        const entry = appWindowByKey(windowKey)
        return entry !== null && !isAppWindowRendererCrashed(entry)
      },
      isCrashed: (windowKey) => {
        const entry = appWindowByKey(windowKey)
        return entry !== null && isAppWindowRendererCrashed(entry)
      },
      getRendererId: (windowKey) => appWindowByKey(windowKey)?.webContentsId ?? null,
      isReady: (windowKey) => {
        const entry = appWindowByKey(windowKey)
        return (
          entry !== null &&
          !isAppWindowRendererCrashed(entry) &&
          runtime.hasLayoutSubscription(windowKey)
        )
      },
      isFocused: (windowKey) => {
        const entry = appWindowByKey(windowKey)
        return entry ? entry.window.isFocused() : false
      },
      getWindowId: (windowKey) => appWindowByKey(windowKey)?.window.id ?? null,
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
          const claims = request.claims ?? [request.primaryClaim]
          const resolvedBounds = seedAndResolveNewSecondaryWindowBounds({
            kind: request.kind,
            windowKey: request.windowKey,
            requestedBounds: request.bounds,
            nativeSettings,
            claims,
            resolveBotSourceWindowKey: (claim) =>
              runtime.windowOwnership.ownerOf(
                workspaceIdentityOf(claim.hostId, claim.homeWorkspaceKey)
              )
          })
          const label = runtime.windowOwnership.describeClaimsTitle(claims)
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
      focusWindow: (windowKey, mode) =>
        focusRegisteredDesktopWindow(windowKey, mode, (deadKey, webContentsId) => {
          void runtime.windowOwnership.handleWindowRendererGone(deadKey, webContentsId)
        }),
      requestRelease: ipc.requestWindowRelease,
      notifyReleaseAborted: (windowKey, transferId) => {
        sendToWindow(windowKey, 'ownership:releaseAborted', { transferId })
      },
      broadcastChanged: (snapshot) => {
        sendToAllFullWindows('ownership:changed', snapshot)
      },
      sendMoved: (windowKey, notice) => {
        sendToWindow(windowKey, 'ownership:moved', notice)
      },
      sendMoveFailed: (windowKey, notice) => {
        sendToWindow(windowKey, 'ownership:moveFailed', notice)
      },
      onBotMovesCommitted: (moves) => {
        carryOverMovedBotFolds({
          moves,
          nativeSettings,
          windowUIStore: appWindowList.ui,
          notifySecondaryWindow: notifyLiveSecondaryWindowUI
        })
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
    openSecondaryWindow: openSecondaryFullWindow,
    nativeSettings
  })

  const crashWatcher = createSecondaryWindowCrashWatcher({
    isQuitting,
    bypassCloseKeys,
    onSecondaryRendererGone: (windowKey, webContentsId) => {
      void runtime.windowOwnership.handleWindowRendererGone(windowKey, webContentsId)
    }
  })

  const unsubscribeRegistry = onAppWindowsChanged((event) => {
    if (event.type === 'registered') {
      crashWatcher.attach(event.entry)
      return
    }
    crashWatcher.detach(event.entry)
    if (event.entry.trust === 'full' && event.entry.windowKey !== MAIN_WINDOW_KEY) {
      void runtime.windowOwnership.handleWindowUnregistered(event.entry.windowKey)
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
      crashWatcher.dispose()
    }
  }
}
