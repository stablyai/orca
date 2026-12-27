import { DaemonProtocolError } from '../../daemon/protocol/daemon-errors'
import { readProviderRelayErrorCode } from '../../daemon/protocol/provider-relay-error'

/** The agent had already ended, or the daemon answered with a refusal; a lost reply proves nothing. */
export function relayWriteNeverReachedAgent(error: Error): boolean {
  const code = readProviderRelayErrorCode(error)
  return (
    ('code' in error && error.code === 'EPIPE') ||
    !(error instanceof DaemonProtocolError) ||
    // The daemon refused before writing: the relay is gone or no longer this app's.
    code === 'relay_not_found' ||
    code === 'relay_not_attached'
  )
}
