import { ipcMain } from 'electron'
import { resumeDesktopRoutes } from '../connections/runtime-environment-direct-routes'
import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import { reverifyLocalBrowserWebRtcPolicies } from '../../../browser/network/egress/local-browser-webrtc-policy'
import { retryRemoteRuntimeSharedControlConnectionsNow } from '../connections/runtime-environment-request-connections'
import { clearRelayDialHolds } from '../connections/runtime-environment-relay-link'
import { retrySshConnectionsAfterNetworkReturn } from '../../ssh/ssh-host-sleep-reconnect'

const RETRY_CONNECTIONS_NOW_CHANNEL = 'runtimeEnvironments:retryConnectionsNow'

export function registerRuntimeEnvironmentRecoveryHandler(ipc: IpcHandleRegistrar = ipcMain): void {
  if (ipc === ipcMain) {
    ipcMain.removeHandler(RETRY_CONNECTIONS_NOW_CHANNEL)
  }
  ipc.handle(RETRY_CONNECTIONS_NOW_CHANNEL, () => {
    // OS wake or network return: a Relay host held offline is dialed now too.
    clearRelayDialHolds()
    resumeDesktopRoutes()
    retryRemoteRuntimeSharedControlConnectionsNow()
    // Window online is main's only network-return signal, including for SSH and OS proxy shifts.
    retrySshConnectionsAfterNetworkReturn()
    reverifyLocalBrowserWebRtcPolicies()
  })
}
