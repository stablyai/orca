import { assertPortNotShadowingListener } from '../../runtime/rpc/transports/websocket/shadowed-port-probe'
import { reserveLocalForwardPort } from '../system-transport/forwarding/system-ssh-forward-port-reservation'

// Loopback answers at once on POSIX; Windows retries a refused SYN for seconds, which also means nothing listens.
const LOOPBACK_PROBE_TIMEOUT_MS = 150

/** Throws EADDRINUSE when a forward on 127.0.0.1:`port` would take over a local 0.0.0.0 or [::] server,
 *  which macOS and Windows allow. */
export async function assertNoLocalServerShadowed(port: number): Promise<void> {
  // A port that can't be bound is left to the start, which reports it or recovers an orphaned `ssh -L`.
  const bindable = await reserveLocalForwardPort(port).then(
    () => true,
    () => false
  )
  if (bindable) {
    await assertPortNotShadowingListener('127.0.0.1', port, LOOPBACK_PROBE_TIMEOUT_MS)
  }
}
