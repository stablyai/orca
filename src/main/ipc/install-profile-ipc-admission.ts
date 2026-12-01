import { ipcMain } from 'electron'
import { runProfileOperation } from '../persistence/loading-store/profile-operation-admission'

/** Install before the first handler, so eager, lazy and runtime-dispatched invokes share admission. */
export function installProfileIpcAdmission(): void {
  const register = ipcMain.handle.bind(ipcMain)
  ipcMain.handle = (channel, listener) => {
    // These two operations already serialize against cutover, including time spent queued for it.
    if (channel === 'orcaProfiles:switch' || channel === 'orcaProfiles:transferProject') {
      register(channel, listener)
      return
    }
    register(channel, (event, ...args) => runProfileOperation(() => listener(event, ...args)))
  }
}
