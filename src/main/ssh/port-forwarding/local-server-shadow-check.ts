import { assertPortNotShadowingListener } from '../../runtime/rpc/transports/websocket/shadowed-port-probe'
import { portForwardManager } from '../application/ssh-application-context'
import { reserveLocalForwardPort } from '../system-transport/forwarding/system-ssh-forward-port-reservation'

// Loopback answers at once on POSIX; Windows retries a refused SYN for seconds, which also means nothing listens.
const LOOPBACK_PROBE_TIMEOUT_MS = 150
// Connections to a busy 0.0.0.0 server can fail a bind beside it for a millisecond or two.
const TRIAL_BIND_ATTEMPTS = 5
const TRIAL_BIND_RETRY_MS = 10

let lastCheck: Promise<void> = Promise.resolve()

async function canBindLoopback(port: number): Promise<boolean> {
  for (let attempt = 1; ; attempt++) {
    const failure = await reserveLocalForwardPort(port).then(
      () => null,
      (error: unknown) => error
    )
    if (failure === null) {
      return true
    }
    const inUse = failure instanceof Error && failure.cause === 'EADDRINUSE'
    if (!inUse || attempt === TRIAL_BIND_ATTEMPTS) {
      return false
    }
    await new Promise((resolve) => setTimeout(resolve, TRIAL_BIND_RETRY_MS))
  }
}

/** Throws EADDRINUSE when a forward on 127.0.0.1:`port` would take over a local 0.0.0.0 or [::] server,
 *  which macOS and Windows allow. Call it before starting a forward on a port a person chose or saved. */
export function assertNoLocalServerShadowed(port: number): Promise<void> {
  // One at a time: another check's trial bind would pass for a holder of the port.
  const check = lastCheck.then(async () => {
    if (port === 0) {
      return
    }
    // A port that can't be bound is left to the start, which reports it or recovers an orphaned `ssh -L`.
    // Connecting to a forward that bound meanwhile would open its remote stream.
    if ((await canBindLoopback(port)) && !portForwardManager?.heldLocalPorts().includes(port)) {
      await assertPortNotShadowingListener('127.0.0.1', port, LOOPBACK_PROBE_TIMEOUT_MS)
    }
  })
  lastCheck = check.catch(() => {})
  return check
}
