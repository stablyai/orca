import { Platform } from 'react-native'
import { OrcaMultiWindow } from '../../modules/orca-multi-window/src'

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

export function openAppWindow(route: string, sideBySide: boolean): boolean {
  if (!route.startsWith('/') || !canOpenAppWindow()) {
    return false
  }
  try {
    return OrcaMultiWindow!.openInNewWindow(route, sideBySide) === true
  } catch {
    return false
  }
}
