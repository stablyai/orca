import { DaemonProtocolError } from '../../daemon/protocol/daemon-errors'

/** The agent had already ended, or the daemon answered with a refusal; a lost reply proves nothing. */
export function relayWriteNeverReachedAgent(error: Error): boolean {
  return (
    ('code' in error && error.code === 'EPIPE') ||
    !(error instanceof DaemonProtocolError) ||
    // The daemon refused before writing: the relay is gone or no longer this app's.
    /^Relay not (found|attached to this client)$/.test(error.message)
  )
}
