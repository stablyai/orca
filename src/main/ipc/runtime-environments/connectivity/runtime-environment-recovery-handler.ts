import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import { reverifyStartedBrowserWebRtcPolicies } from '../../../browser/hub/browser-hub-loader'
import { retryRemoteRuntimeSharedControlConnectionsNow } from '../../../runtime/environments/connections/runtime-environment-request-connections'
import { closeAllIdleReadSockets } from '../../../runtime/environments/connections/runtime-environment-reused-reads'
import { clearRelayDialHolds } from '../../../runtime/environments/connections/runtime-environment-relay-link'
import { retrySshConnectionsAfterNetworkReturn } from '../../ssh/ssh-host-sleep-reconnect'

const RETRY_CONNECTIONS_NOW_CHANNEL = 'runtimeEnvironments:retryConnectionsNow'

export function registerRuntimeEnvironmentRecoveryHandler(ipc: IpcHandleRegistrar = ipcMain): void {
  if (ipc === ipcMain) {
    ipcMain.removeHandler(RETRY_CONNECTIONS_NOW_CHANNEL)
  }
  ipc.handle(RETRY_CONNECTIONS_NOW_CHANNEL, () => {
    // OS wake or network return: a Relay host held offline is dialed now too.
    clearRelayDialHolds()
    closeAllIdleReadSockets()
    retryRemoteRuntimeSharedControlConnectionsNow()
    // Window online is main's only network-return signal, including for SSH and OS proxy shifts.
    retrySshConnectionsAfterNetworkReturn()
    reverifyStartedBrowserWebRtcPolicies()
  })
}
