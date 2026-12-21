import { app, BrowserWindow } from 'electron'
import { clampEditorFontZoomLevel } from '../../../shared/editor/editor-font-zoom'
import type { KeybindingOverrides } from '../../../shared/keybindings/types'
import { resolveNativeChatAppearanceSettings } from '../../../shared/native-chat/settings/native-chat-appearance-settings'
import {
  pickWindowChromeLayoutUIState,
  snapshotWindowChromeUIState
} from '../../../shared/ui-chrome/window-chrome-ui-state'
import {
  MAIN_WINDOW_KEY,
  type BotWindowClaim,
  type WindowClaim
} from '../../../shared/window-ownership/window-claims'
import type {
  WindowBoundsRect,
  WindowDropPoint
} from '../../../shared/window-ownership/window-ownership-contracts'
import type { NativeSettingsProjection } from '../../core-desktop/native-settings-projection'
import { translateMain } from '../../i18n/main-i18n'
import { openAppWindow } from '../app-window-factory'
import { appWindowByKey, focusedFullWindow } from '../app-window-registry'
import { resolveMainWindowZoomLevel } from '../secondary-window-zoom'
import { appWindowList } from '../window-list/app-window-list-coordinator'
import {
  minimumSizeForAppWindowKind,
  type SecondaryAppWindowKind
} from '../window-list/window-list-types'
import {
  DEFAULT_SECONDARY_WINDOW_SIZE,
  resolveDisplayWorkAreaForBounds,
  resolveInitialSecondaryWindowBounds,
  resolveInitialSecondaryWindowChromeUI
} from './secondary-window-initial-bounds'
import { seedMovedBotsFoldState } from './bot-fold-carryover-sync'
import { installSecondaryWindowQuitCloseLifecycle } from './secondary-window-quit-close'
import { watchBrowserWindowReadiness } from '../../browser/guest-lifecycle/browser-main-window-readiness'
import { mainProcessState } from '../../startup/main-process-state'
import { isHiddenHelperContents } from '../../browser/hidden-helper-window'
import { closingWindowQuitsApp } from '../../startup/quit/window-all-closed-quit-policy'

function countOtherOpenBrowserWindows(window: BrowserWindow): number | null {
  if (typeof BrowserWindow?.getAllWindows !== 'function') {
    return null
  }
  let count = 0
  for (const candidate of BrowserWindow.getAllWindows()) {
    if (
      candidate !== window &&
      !candidate.isDestroyed() &&
      !isHiddenHelperContents(candidate.webContents)
    ) {
      count += 1
    }
  }
  return count
}

export function seedAndResolveNewSecondaryWindowBounds(params: {
  readonly kind: SecondaryAppWindowKind
  readonly windowKey: string
  readonly dropPoint?: WindowDropPoint
  readonly requestedBounds?: WindowBoundsRect | null
  readonly nativeSettings: NativeSettingsProjection | null
  readonly claims?: readonly WindowClaim[]
  readonly resolveBotSourceWindowKey?: (claim: BotWindowClaim) => string
}): WindowBoundsRect | null {
  const { kind, windowKey, requestedBounds, nativeSettings, claims, resolveBotSourceWindowKey } =
    params
  const snapshotUI = nativeSettings
    ? snapshotWindowChromeUIState(nativeSettings.getUI())
    : { collapsedGroups: [], botChatFolds: {} }
  const baseUI =
    claims && claims.length > 0
      ? seedMovedBotsFoldState({
          baseUI: snapshotUI,
          claims,
          resolveBotSourceWindowKey,
          nativeSettings,
          windowUIStore: appWindowList.ui
        })
      : snapshotUI
  const sourceWindow = focusedFullWindow() ?? appWindowByKey(MAIN_WINDOW_KEY)
  // Filter state starts from main's values; only frame chrome inherits from a secondary source window.
  const sourceUI =
    sourceWindow && sourceWindow.windowKey !== MAIN_WINDOW_KEY
      ? pickWindowChromeLayoutUIState(appWindowList.ui.get(sourceWindow.windowKey))
      : undefined
  const sourceBounds = sourceWindow ? safeWindowBoundsOf(sourceWindow.window) : null
  const resolvedBounds = resolveInitialSecondaryWindowBounds({
    requestedBounds,
    sourceBounds,
    minimum: minimumSizeForAppWindowKind(kind),
    dropPoint: params.dropPoint,
    workArea: resolveDisplayWorkAreaForBounds(
      params.dropPoint
        ? {
            x: Math.round(params.dropPoint.x),
            y: Math.round(params.dropPoint.y),
            width: 1,
            height: 1
          }
        : sourceBounds
    )
  })
  const initialWidth = resolvedBounds?.width ?? DEFAULT_SECONDARY_WINDOW_SIZE[kind].width
  const mainEditorZoom = clampEditorFontZoomLevel(nativeSettings?.getUI().editorFontZoomLevel ?? 0)
  const mainChatFontSize = resolveNativeChatAppearanceSettings(
    nativeSettings?.getSettings().nativeChatAppearance
  ).fontSize
  appWindowList.ui.seed(
    windowKey,
    resolveInitialSecondaryWindowChromeUI(
      {
        ...baseUI,
        ...sourceUI,
        uiZoomLevel: resolveMainWindowZoomLevel(nativeSettings),
        editorFontZoomLevel: mainEditorZoom,
        nativeChatFontSize: mainChatFontSize
      },
      initialWidth,
      kind
    )
  )
  return resolvedBounds
}

export function safeWindowBoundsOf(window: BrowserWindow): WindowBoundsRect | null {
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

export function createSecondaryFullWindowOpener(deps: {
  readonly handleWindowClosing: (
    windowKey: string,
    bounds: WindowBoundsRect | null
  ) => Promise<boolean>
  readonly nativeSettings: NativeSettingsProjection | null
  readonly isQuitting: () => boolean
  readonly onQuitAborted?: () => void
  readonly bypassCloseKeys: Set<string>
  readonly getKeybindings?: () => KeybindingOverrides | undefined
}) {
  const {
    handleWindowClosing,
    nativeSettings,
    isQuitting,
    onQuitAborted,
    bypassCloseKeys,
    getKeybindings
  } = deps
  const wiredCloseWindows = new WeakSet<BrowserWindow>()
  const closingInFlight = new Set<string>()

  const installCloseInterceptor = (windowKey: string, window: BrowserWindow): void => {
    if (wiredCloseWindows.has(window)) {
      return
    }
    wiredCloseWindows.add(window)
    const quitClose = installSecondaryWindowQuitCloseLifecycle({
      window,
      isQuitting,
      onQuitAborted
    })
    let pendingLastWindowQuit = false
    window.on('close', (event) => {
      if (bypassCloseKeys.has(windowKey)) {
        return
      }
      if (isQuitting()) {
        quitClose.handleQuitClose(event)
        return
      }
      const otherOpenWindowCount = countOtherOpenBrowserWindows(window)
      if (
        !closingInFlight.has(windowKey) &&
        otherOpenWindowCount !== null &&
        closingWindowQuitsApp({
          platform: process.platform,
          isServeMode: mainProcessState.isServeMode,
          hasOpenedMainWindow: mainProcessState.hasOpenedMainWindow,
          otherOpenWindowCount
        })
      ) {
        // Defer quit past this close event so before-quit freezes window-list.json while the pop-out is still open.
        event.preventDefault()
        if (!pendingLastWindowQuit) {
          pendingLastWindowQuit = true
          setImmediate(() => {
            pendingLastWindowQuit = false
            if (!window.isDestroyed() && !isQuitting()) {
              app.quit()
            }
          })
        }
        return
      }
      // Prevent default so quiesce can flush drafts and confirm transfer before destroying the window (§6.1).
      event.preventDefault()
      if (closingInFlight.has(windowKey)) {
        return
      }
      closingInFlight.add(windowKey)
      const bounds = safeWindowBoundsOf(window)
      void handleWindowClosing(windowKey, bounds)
        .then((transferred) => {
          if (!transferred || window.isDestroyed()) {
            return
          }
          bypassCloseKeys.add(windowKey)
          try {
            window.destroy()
          } finally {
            bypassCloseKeys.delete(windowKey)
          }
        })
        .catch((error: unknown) => {
          console.warn(`[window-ownership] close transfer failed for "${windowKey}":`, error)
          if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
            try {
              window.webContents.send('ownership:moveFailed', {
                workspaces: [],
                targetWindowKey: MAIN_WINDOW_KEY,
                reason: 'close_transfer_failed'
              })
            } catch {
              // Ignore send failure on a disposing window.
            }
          }
        })
        .finally(() => {
          closingInFlight.delete(windowKey)
        })
    })
  }

  return (params: {
    readonly kind: SecondaryAppWindowKind
    readonly windowKey: string
    readonly title?: string | null
    readonly bounds?: WindowBoundsRect | null
    readonly maximized?: boolean
    readonly fullScreen?: boolean
    readonly showOnReady: boolean
  }): BrowserWindow => {
    const minimum = minimumSizeForAppWindowKind(params.kind)
    const defaults = DEFAULT_SECONDARY_WINDOW_SIZE[params.kind]
    const trimmedTitle = params.title?.trim()
    const resolvedTitle = trimmedTitle
      ? translateMain('menu.windowTitleFormat', '{{title}} — Orca', { title: trimmedTitle })
      : 'Orca'
    const win = openAppWindow({
      kind: params.kind,
      windowKey: params.windowKey,
      html: 'index.html',
      restore: 'window-list',
      title: () => resolvedTitle,
      size: {
        width: defaults.width,
        height: defaults.height,
        minWidth: minimum.minWidth,
        minHeight: minimum.minHeight
      },
      initialBounds: params.bounds ?? null,
      initialMaximized: params.maximized,
      initialFullScreen: params.fullScreen,
      getInitialZoomLevel: () =>
        appWindowList.ui.get(params.windowKey)?.uiZoomLevel ??
        resolveMainWindowZoomLevel(nativeSettings),
      showOnReady: params.showOnReady,
      nativeSettings,
      getKeybindings
    })
    installCloseInterceptor(params.windowKey, win)
    watchBrowserWindowReadiness(win)
    return win
  }
}
