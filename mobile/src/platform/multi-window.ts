import { Platform } from 'react-native'
import { OrcaMultiWindow } from '../../modules/orca-multi-window/src'
import {
  BRIDGE_MAX_ROUTE_HREF_CHARS,
  BRIDGE_ROUTE_HREF_PATTERN
} from '../mobile-web-shell/bridge/protocol/bridge-caps'

export type AppWindowInfo = Readonly<{
  /** Empty for the main window. */
  windowId: string
  /** Where a secondary window was asked to open; null for the main window. */
  route: string | null
  secondary: boolean
}>

const MAIN_WINDOW: AppWindowInfo = { windowId: '', route: null, secondary: false }
let cachedWindowInfo: AppWindowInfo | null = null

export function appWindowInfo(): AppWindowInfo {
  if (cachedWindowInfo !== null) {
    return cachedWindowInfo
  }
  if (Platform.OS !== 'android' || OrcaMultiWindow === null) {
    cachedWindowInfo = MAIN_WINDOW
    return cachedWindowInfo
  }
  try {
    const info = OrcaMultiWindow.getWindowInfo()
    cachedWindowInfo = {
      windowId: info.windowId,
      route: info.route === '' ? null : info.route,
      secondary: info.secondary === true
    }
  } catch {
    cachedWindowInfo = MAIN_WINDOW
  }
  return cachedWindowInfo
}

export function isSecondaryAppWindow(): boolean {
  return appWindowInfo().secondary
}

export function canOpenAppWindow(): boolean {
  return Platform.OS === 'android' && OrcaMultiWindow !== null
}

// LAUNCH_ADJACENT needs Android 7; older devices would silently behave like a plain new window.
export function canOpenAppWindowSplitScreen(): boolean {
  return canOpenAppWindow() && Number(Platform.Version) >= 24
}

/** Shared with the native route validator: bounded, relative, no empty/dot/backslash segments or fragment. */
export function isAllowedAppWindowRoute(route: string): boolean {
  return (
    route.length > 0 &&
    route.length <= BRIDGE_MAX_ROUTE_HREF_CHARS &&
    BRIDGE_ROUTE_HREF_PATTERN.test(route)
  )
}

export function openAppWindow(route: string, sideBySide: boolean): boolean {
  if (!isAllowedAppWindowRoute(route) || !canOpenAppWindow()) {
    return false
  }
  try {
    return OrcaMultiWindow!.openInNewWindow(route, sideBySide) === true
  } catch {
    return false
  }
}
