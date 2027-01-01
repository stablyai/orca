import type { KeybindingOverrides } from '#shared/keybindings/types'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WindowFolds,
  type WindowOwnershipSnapshot
} from '#shared/window-ownership/window-claims'
import { movedWorkspaces } from '#shared/window-ownership/window-ownership-snapshot-reader'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import { isFloatingWorkspaceId } from '#shared/workspace/identity/floating-workspace-worktree'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { NativeSettingsProjection } from '../../core-desktop/native-settings-projection'
import { translateMain } from '../../i18n/main-i18n'
import type {
  OpenOwnedWindowRequest,
  WindowOwnershipPersistencePort,
  WindowOwnershipWindowPort
} from '../../runtime/window-ownership/window-ownership-ports'
import { workspaceRefForClaim } from '../../runtime/window-ownership/window-arrival-front'
import {
  appWindowByKey,
  fullAppWindows,
  isAppWindowRendererCrashed,
  onAppWindowsChanged
} from '../app-window-registry'
import { sendToAllFullWindows } from '../app-window-routing'
import { appWindowList } from '../window-list/app-window-list-coordinator'
import { foldsForNewWindow, readWindowFolds } from './window-folds'
import type { DesktopWindowOwnershipCore } from './desktop-window-ownership-core'
import { installDesktopWindowOwnershipIpc } from './desktop-window-ownership-ipc'
import { installFloatingDragRow } from './floating-drag-row-window'
import { registerWindowDropHighlightIpc } from './window-drop-highlight'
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

export type DesktopWindowHostDeps = {
  readonly core: DesktopWindowOwnershipCore
  readonly nativeSettings: NativeSettingsProjection | null
  readonly isQuitting: () => boolean
  readonly onQuitAborted?: () => void
  readonly getKeybindings?: () => KeybindingOverrides | undefined
}

type DesktopWindowHostWindowPort = Omit<WindowOwnershipWindowPort, 'openWindow'> & {
  openWindow(request: OpenOwnedWindowRequest, titleOverride?: string | null): boolean
}

export type DesktopWindowHost = {
  readonly windows: DesktopWindowHostWindowPort
  readonly persistence: WindowOwnershipPersistencePort
  dispose(): void
}

export function createDesktopWindowHost(deps: DesktopWindowHostDeps): DesktopWindowHost {
  const { core, nativeSettings, isQuitting, onQuitAborted, getKeybindings } = deps
  const bypassCloseKeys = new Set<string>()
  const openSecondaryFullWindow = createSecondaryFullWindowOpener({
    handleWindowClosing: (windowKey, bounds) => core.handleWindowClosing(windowKey, bounds),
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

  // A window closes before its last move is broadcast.
  const closedWindowFolds = new Map<string, WindowFolds>()
  const restoredOwners = new Map<string, string>()
  let owners: WindowOwnershipSnapshot['ownerByWorkspace'] | undefined

  const ipc = installDesktopWindowOwnershipIpc({ core })
  const floatingRow = installFloatingDragRow()
  const dropHighlight = registerWindowDropHighlightIpc(core, floatingRow?.view)

  const windows: DesktopWindowHostWindowPort = {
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
        (core.hasLayoutSubscription?.(windowKey) ?? true)
      )
    },
    isFocused: (windowKey) => {
      const entry = appWindowByKey(windowKey)
      return entry ? entry.window.isFocused() : false
    },
    getWindowId: (windowKey) => appWindowByKey(windowKey)?.window.id ?? null,
    openMainWindow: async (options) => {
      try {
        return await openMainWindowIfAvailable(options)
      } catch (error) {
        console.warn('[window-ownership] Failed to reopen main window:', error)
        return false
      }
    },
    translateLabel: (key) =>
      key === 'mainWindow'
        ? translateMain('menu.mainWindow', 'Main Window')
        : translateMain('sidebar.windowMenu.floatingTerminal', 'Floating Terminal'),
    formatClaimsOverflow: (count) =>
      translateMain('sidebar.windowMenu.andMore', 'and {{count}} more', {
        count,
        defaultValue_one: 'and {{count}} more'
      }),
    openWindow: (request, titleOverride) => {
      try {
        const claims = request.claims ?? [request.primaryClaim]
        const resolvedBounds = seedAndResolveNewSecondaryWindowBounds({
          ...request,
          requestedBounds: request.bounds,
          nativeSettings,
          folds: foldsForNewWindow(
            claims,
            (claim) => {
              const ref = workspaceRefForClaim(claim)
              return ref
                ? core.ownerOf(workspaceIdentityOf(ref.hostId, ref.workspaceKey))
                : MAIN_WINDOW_KEY
            },
            (key) => readWindowFolds(key, nativeSettings)
          )
        })
        const label =
          titleOverride !== undefined ? titleOverride : (core.describeClaimsTitle?.(claims) ?? null)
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
    waitUntilReady: (windowKey, timeoutMs) => core.waitUntilWindowReady(windowKey, timeoutMs),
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
      closedWindowFolds.set(windowKey, readWindowFolds(windowKey, nativeSettings))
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
        void core.handleWindowRendererGone(deadKey, webContentsId)
      }),
    selectWorkspace: (windowKey, ref, options) => {
      const worktreeId = ref.workspaceKey
      const isFolder = parseWorkspaceKey(worktreeId)?.type === 'folder'
      const isFloating = isFloatingWorkspaceId(worktreeId)
      const repoId =
        !isFolder && !isFloating && worktreeId.includes('::')
          ? getRepoIdFromWorktreeId(worktreeId)
          : undefined
      if (repoId !== undefined || isFolder || isFloating) {
        sendToWindow(windowKey, 'ui:activateWorktree', {
          ...(repoId !== undefined ? { repoId } : {}),
          worktreeId,
          executionHostId: ref.hostId,
          keepFolds: true,
          ...(options?.tabId ? { tabId: options.tabId } : {}),
          ...(options?.leafId ? { leafId: options.leafId } : {}),
          ...(options?.providesInitialSurface ? { providesInitialSurface: true } : {})
        })
      }
    },
    requestRelease: ipc.requestWindowRelease,
    notifyReleaseAborted: (windowKey, transferId) => {
      sendToWindow(windowKey, 'ownership:releaseAborted', { transferId })
    },
    broadcastChanged: (snapshot) => {
      dropHighlight.claimsChanged()
      const left = Map.groupBy(
        movedWorkspaces(owners ?? Object.fromEntries(restoredOwners), snapshot.ownerByWorkspace),
        ({ from }) => from
      )
      owners = snapshot.ownerByWorkspace
      restoredOwners.clear()
      const foldsByWindow = Object.fromEntries(
        [...left].map(([key, moves]) => [
          key,
          {
            ...(closedWindowFolds.get(key) ?? readWindowFolds(key, nativeSettings)),
            departedWorkspaces: moves.map(({ workspace }) => workspace)
          }
        ])
      )
      closedWindowFolds.clear()
      sendToAllFullWindows(
        'ownership:changed',
        left.size > 0 ? { ...snapshot, foldsByWindow } : snapshot
      )
    },
    sendMoved: (windowKey, notice) => {
      sendToWindow(windowKey, 'ownership:moved', notice)
    },
    sendMoveFailed: (windowKey, notice) => {
      sendToWindow(windowKey, 'ownership:moveFailed', notice)
    },
    getBounds: (windowKey) => {
      const entry = appWindowByKey(windowKey)
      return entry ? safeWindowBoundsOf(entry.window) : null
    },
    listRegisteredWindowKeys: () => fullAppWindows().map((entry) => entry.windowKey)
  }

  const persistence: WindowOwnershipPersistencePort = {
    setWindowPayload: (windowKey, payload, options) => {
      appWindowList.setWindowPayload(windowKey, payload, options)
    },
    clearWindowPayload: (windowKey) => {
      appWindowList.setWindowPayload(windowKey, undefined)
    }
  }

  // Register the restore filter and window openers BEFORE restoreSecondaryWindowsAfterPrimary.
  const unregisterRestore = registerDesktopWindowOwnershipRestore({
    restoredWindow: (windowKey) => core.restoredWindow(windowKey),
    openSecondaryWindow: (args) => {
      // The backend can finish restoring before its first ownership push reaches this host.
      if (!owners) {
        for (const claim of core.restoredWindow(args.windowKey)?.payload.claims ?? []) {
          const ref = workspaceRefForClaim(claim)
          if (ref) {
            restoredOwners.set(workspaceIdentityOf(ref.hostId, ref.workspaceKey), args.windowKey)
          }
        }
      }
      return openSecondaryFullWindow(args)
    },
    nativeSettings
  })

  const crashWatcher = createSecondaryWindowCrashWatcher({
    isQuitting,
    bypassCloseKeys,
    onSecondaryRendererGone: (windowKey, webContentsId) => {
      void core.handleWindowRendererGone(windowKey, webContentsId)
    }
  })

  const unsubscribeRegistry = onAppWindowsChanged((event) => {
    if (event.type === 'registered') {
      crashWatcher.attach(event.entry)
      return
    }
    crashWatcher.detach(event.entry)
    if (event.entry.trust === 'full' && event.entry.windowKey !== MAIN_WINDOW_KEY) {
      void core.handleWindowUnregistered(event.entry.windowKey)
    }
  })

  return {
    windows,
    persistence,
    dispose: () => {
      dropHighlight.dispose()
      floatingRow?.dispose()
      ipc.dispose()
      unregisterRestore()
      unsubscribeRegistry()
      crashWatcher.dispose()
    }
  }
}
