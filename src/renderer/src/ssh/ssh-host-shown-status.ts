import {
  sshManagedServerIsDown,
  type SshConnectionState,
  type SshConnectionStatus
} from '../../../shared/remote-runtime/ssh/ssh-types'

/** A host whose Orca server cannot start is of no use, even while its SSH link is up. */
export function sshHostShownStatus(state: SshConnectionState | undefined): SshConnectionStatus {
  const status = state?.status ?? 'disconnected'
  const server = state?.managedServer
  const serving = server?.kind === 'managed' ? server.serving : undefined
  return status === 'connected' && sshManagedServerIsDown(serving) ? 'error' : status
}
