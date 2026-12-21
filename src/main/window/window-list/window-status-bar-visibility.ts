import { decodeWindowOwnershipPayload } from '../../../shared/window-ownership/window-claims'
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

/** Main, project, and sidebar windows currently holding a bot claim render the status bar. */
export function windowSupportsStatusBar(kind: AppWindowKind, payload?: unknown): boolean {
  if (kind === 'main' || kind === 'project') {
    return true
  }
  if (kind !== 'bot' && kind !== 'workspace') {
    return false
  }
  const decoded = decodeWindowOwnershipPayload(payload)
  return decoded ? decoded.claims.some((claim) => claim.kind === 'bot') : kind === 'bot'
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
    fullWindows?: () => readonly (Pick<AppWindowEntry, 'windowKey' | 'kind'> & {
      readonly window: Pick<AppWindowEntry['window'], 'isDestroyed'>
    })[]
    windowUIStore?: Pick<WindowListUIStore, 'get' | 'getPayload'>
  }
): boolean {
  const getWindows = deps?.fullWindows ?? fullAppWindows
  const windowUIStore = deps?.windowUIStore ?? appWindowList.ui
  const liveFull = getWindows().filter((entry) => !entry.window.isDestroyed())
  if (liveFull.length === 0) {
    return mainStatusBarVisible
  }
  for (const entry of liveFull) {
    if (!windowSupportsStatusBar(entry.kind, windowUIStore.getPayload?.(entry.windowKey))) {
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
  windowUIStore: Pick<
    WindowListUIStore,
    'get' | 'getPayload' | 'onChanged' | 'onPayloadChanged'
  > = appWindowList.ui
): ProviderAccountStatusBarVisibilitySource {
  return {
    isAnyVisible: (mainStatusBarVisible) =>
      isAnyWindowStatusBarVisible(mainStatusBarVisible, { windowUIStore }),
    onChanged: (listener) => {
      const unsubscribeWindows = onAppWindowsChanged((event) => {
        if (event.entry.kind !== 'tab') {
          listener()
        }
      })
      const unsubscribeUI = windowUIStore.onChanged(() => {
        listener()
      })
      const unsubscribePayload = windowUIStore.onPayloadChanged?.(() => {
        listener()
      })
      return () => {
        unsubscribeWindows()
        unsubscribeUI()
        unsubscribePayload?.()
      }
    }
  }
}
