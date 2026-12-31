import { retryRemoteRuntimeSharedControlConnectionsNow } from '../../../runtime/environments/connections/runtime-environment-request-connections'
import { closeAllIdleReadSockets } from '../../../runtime/environments/connections/runtime-environment-reused-reads'
import { clearRelayDialHolds } from '../../../runtime/environments/connections/runtime-environment-relay-link'
import { retrySshConnectionsAfterNetworkReturn } from '../../ssh/ssh-host-sleep-reconnect'

export function retryConnectionsNow(): void {
  // OS wake or network return: a Relay host held offline is dialed now too.
  clearRelayDialHolds()
  closeAllIdleReadSockets()
  retryRemoteRuntimeSharedControlConnectionsNow()
  // Window online is main's only network-return signal, including for SSH and OS proxy shifts.
  retrySshConnectionsAfterNetworkReturn()
}
