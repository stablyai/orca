/**
 * #68299: WSL hosts keep their own session search index, like paired servers, but the
 * remote-server catalog leaves them out and probes what it lists. Their rows read the host's
 * live WSL status instead, so Settings never dials, and never boots, a stopped distro (E9).
 */
import type { RuntimeHostConnectionState } from '../../../../../shared/remote-runtime/host-status/runtime-host-connection-state'
import type { WslHostStatus } from '../../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'

/** Only a running server is asked; a starting one reads as checking, anything else as offline. */
export function wslHostSessionSearchConnection(
  status: Pick<WslHostStatus, 'state'> | undefined
): RuntimeHostConnectionState {
  switch (status?.state) {
    case 'ready':
      return 'connected'
    case 'connecting':
    case 'reconnecting':
      return 'checking'
    case 'distro-stopped':
    case 'idle':
    case 'unverifiable':
    case 'failed':
    case 'closed':
    case undefined:
      return 'disconnected'
  }
}
