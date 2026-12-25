import { app } from 'electron'
import { getDevInstanceIdentity } from '../startup/profile-startup/dev-instance-identity'

// Unpackaged runs have no Start menu shortcut registering the base id, so toasts use the exe path.
export function getWindowsNotificationAppUserModelId(): string {
  return app.isPackaged ? getDevInstanceIdentity(false, null).appUserModelId : process.execPath
}
