import { connect } from 'node:net'

const WILDCARD_HOSTS = new Set(['0.0.0.0', '::', ''])
const PROBE_TIMEOUT_MS = 1_000

/** Windows/macOS permit loopback binds over existing wildcard listeners, redirecting paired clients; report EADDRINUSE so the port ladder moves on.
 * Probe by loopback connect: trial wildcard listening raises Windows Firewall prompts. Linux already refuses overlapping binds. */
export async function assertPortNotShadowingListener(
  host: string,
  port: number,
  timeoutMs = PROBE_TIMEOUT_MS,
  signal?: AbortSignal
): Promise<void> {
  signal?.throwIfAborted()
  if (port === 0 || WILDCARD_HOSTS.has(host)) {
    return
  }
  const answered = await new Promise<boolean>((resolve) => {
    const socket = connect({ host, port })
    const abort = (): void => settle(false)
    const settle = (value: boolean): void => {
      signal?.removeEventListener('abort', abort)
      socket.destroy()
      resolve(value)
    }
    signal?.addEventListener('abort', abort, { once: true })
    socket.setTimeout(timeoutMs, () => settle(false))
    socket.once('connect', () => settle(true))
    socket.once('error', () => settle(false))
  })
  signal?.throwIfAborted()
  if (answered) {
    throw Object.assign(new Error(`listen EADDRINUSE: ${host}:${port} already answers`), {
      code: 'EADDRINUSE',
      syscall: 'listen',
      port
    })
  }
}
