import { isAppSilencedByMacosFocus } from './macos-focus-state'
import { getMacosNotificationBundleId } from './macos-notification-bundle-id'
import { isAppSilencedByWindowsFocusAssist } from './windows-focus-state'
import { getWindowsNotificationAppUserModelId } from './windows-notification-app-user-model-id'

/** True when a system Focus may silence Topo's notifications, so Topo must not play their sound. */
export async function isTopoSilencedByFocus(): Promise<boolean> {
  if (process.platform === 'darwin') {
    return isAppSilencedByMacosFocus(getMacosNotificationBundleId())
  }
  if (process.platform === 'win32') {
    return isAppSilencedByWindowsFocusAssist(getWindowsNotificationAppUserModelId())
  }
  return false
}
