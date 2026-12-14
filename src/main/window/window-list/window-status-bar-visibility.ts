import type { ProviderAccountStatusBarVisibilitySource } from '../../providers/accounts/provider-account-services'
import {
  focusedFullWindow,
  fullAppWindows,
  onAppWindowsChanged,
  type AppWindowEntry,
  type AppWindowKind
} from '../app-window-registry'
import { appWindowList } from './app-window-list-coordinator'
import type { WindowListUIStore } from './window-list-metadata'

/** Only main, project, and bot windows render the status bar; workspace and tab windows omit it. */
export function windowSupportsStatusBar(kind: AppWindowKind): boolean {
  return kind === 'main' || kind === 'project' || kind === 'bot'
}

/** Focused full window's effective status bar visibility for the native Appearance menu checkbox. */
export function isFocusedWindowStatusBarVisible(
  mainStatusBarVisible: boolean,
  windowUIStore: Pick<WindowListUIStore, 'get'> = appWindowList.ui
): boolean {
  const focusedKey = focusedFullWindow()?.windowKey
  const focusedStatusBar = focusedKey ? windowUIStore.get(focusedKey)?.statusBarVisible : undefined
  return (focusedStatusBar ?? mainStatusBarVisible) !== false
}

/** True while any live window that can render a status bar has it visible. */
export function isAnyWindowStatusBarVisible(
  mainStatusBarVisible: boolean,
  deps?: {
    fullWindows?: () => readonly AppWindowEntry[]
    windowUIStore?: Pick<WindowListUIStore, 'get'>
  }
): boolean {
  const getWindows = deps?.fullWindows ?? fullAppWindows
  const windowUIStore = deps?.windowUIStore ?? appWindowList.ui
  const liveFull = getWindows().filter((entry) => !entry.window.isDestroyed())
  if (liveFull.length === 0) {
    return mainStatusBarVisible
  }
  for (const entry of liveFull) {
    if (!windowSupportsStatusBar(entry.kind)) {
      continue
    }
    if (entry.kind === 'main') {
      if (mainStatusBarVisible) {
        return true
      }
      continue
    }
    if ((windowUIStore.get(entry.windowKey)?.statusBarVisible ?? mainStatusBarVisible) !== false) {
      return true
    }
  }
  return false
}

/** Desktop source keeping provider usage polling active while any open full window shows the status bar. */
export function createDesktopStatusBarVisibilitySource(
  windowUIStore: Pick<WindowListUIStore, 'get' | 'onChanged'> = appWindowList.ui
): ProviderAccountStatusBarVisibilitySource {
  return {
    isAnyVisible: (mainStatusBarVisible) =>
      isAnyWindowStatusBarVisible(mainStatusBarVisible, { windowUIStore }),
    onChanged: (listener) => {
      const unsubscribeWindows = onAppWindowsChanged((event) => {
        if (windowSupportsStatusBar(event.entry.kind)) {
          listener()
        }
      })
      const unsubscribeUI = windowUIStore.onChanged(() => {
        listener()
      })
      return () => {
        unsubscribeWindows()
        unsubscribeUI()
      }
    }
  }
}
