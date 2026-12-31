import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import { reverifyStartedBrowserWebRtcPolicies } from '../../../browser/hub/browser-hub-loader'
import { retryConnectionsNow } from './runtime-environment-retry'

const RETRY_CONNECTIONS_NOW_CHANNEL = 'runtimeEnvironments:retryConnectionsNow'

export function registerRuntimeEnvironmentRecoveryHandler(ipc: IpcHandleRegistrar = ipcMain): void {
  if (ipc === ipcMain) {
    ipcMain.removeHandler(RETRY_CONNECTIONS_NOW_CHANNEL)
  }
  ipc.handle(RETRY_CONNECTIONS_NOW_CHANNEL, () => {
    retryConnectionsNow()
    reverifyStartedBrowserWebRtcPolicies()
  })
}
