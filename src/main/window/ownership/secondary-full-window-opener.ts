import type { BrowserWindow } from 'electron'
import type { WindowBoundsRect } from '../../../shared/window-ownership/window-ownership-contracts'
import type { NativeSettingsProjection } from '../../core-desktop/native-settings-projection'
import { translateMain } from '../../i18n/main-i18n'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { openAppWindow } from '../app-window-factory'
import {
  minimumSizeForAppWindowKind,
  type SecondaryAppWindowKind
} from '../window-list/window-list-types'

const DEFAULT_SECONDARY_SIZE: Record<SecondaryAppWindowKind, { width: number; height: number }> = {
  project: { width: 1200, height: 800 },
  bot: { width: 1100, height: 760 },
  workspace: { width: 1000, height: 720 },
  tab: { width: 800, height: 600 }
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
  readonly runtime: OrcaRuntimeService
  readonly nativeSettings: NativeSettingsProjection | null
  readonly isQuitting: () => boolean
  readonly bypassCloseKeys: Set<string>
}) {
  const { runtime, nativeSettings, isQuitting, bypassCloseKeys } = deps
  const wiredCloseWindows = new WeakSet<BrowserWindow>()

  const installCloseInterceptor = (windowKey: string, window: BrowserWindow): void => {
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
      const bounds = safeWindowBoundsOf(window)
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
    const defaults = DEFAULT_SECONDARY_SIZE[params.kind]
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
      showOnReady: params.showOnReady,
      nativeSettings
    })
    installCloseInterceptor(params.windowKey, win)
    return win
  }
}
