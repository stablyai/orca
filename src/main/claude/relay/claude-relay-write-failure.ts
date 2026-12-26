import { DaemonProtocolError } from '../../daemon/protocol/daemon-errors'
import { readProviderRelayRefusal } from '../../daemon/protocol/provider-relay-refusal'

/** The agent had already ended, or the daemon answered with a refusal; a lost reply proves nothing. */
export function relayWriteNeverReachedAgent(error: Error): boolean {
  const refusal = readProviderRelayRefusal(error)
  return (
    ('code' in error && error.code === 'EPIPE') ||
    !(error instanceof DaemonProtocolError) ||
    // The daemon refused before writing: the relay is gone or no longer this app's.
    refusal === 'relay_not_found' ||
    refusal === 'relay_not_attached'
  )
}
