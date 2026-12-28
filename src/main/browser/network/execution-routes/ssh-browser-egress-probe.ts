import type { SshConnection } from '../../../ssh/connection/ssh-connection'
import type { SystemSshCommandChannel } from '../../../ssh/system-transport/system-ssh-command'
import {
  SYSTEM_SSH_TRANSPORT_EXIT_CODE,
  SystemSshCommandExitError,
  waitForChannelClose
} from '../../../ssh/system-transport/system-ssh-operation-lifecycle'
import { isAuthError } from '../../../ssh/connection/reconnect/ssh-reconnect-error-classification'
import type { TcpForwardingVerdict } from '../../../ssh/port-forwarding/ssh-tcp-forwarding-probe'
import { lastChannelOpenFailure } from '../../../ssh/port-forwarding/system-ssh-port-forward-provider'
import type { SystemSshDynamicForwardProcess } from '../../../ssh/system-transport/forwarding/system-ssh-dynamic-forward-process'
import { openConnectedSocket } from '../tunnels/browser-network-connected-socket'
import { SystemSshSocksClientSocket } from '../tunnels/system-ssh-socks-client-socket'

/**
 * A non-loopback literal every OS refuses at once (nothing listens on its discard port), so a host
 * that forwards normally answers "connect failed" fast, while a host that forwards only to its own
 * loopback, or not at all, answers "administratively prohibited".
 */
const EGRESS_PROBE_TARGET = { host: '0.0.0.0', port: 9 } as const
const EGRESS_PROBE_TIMEOUT_MS = 4_000
// ssh logs a refused open just before it drops the SOCKS client; the two can arrive out of order.
const FAILURE_LOG_GRACE_MS = 500

/** `refused` only on the host's own policy answer; anything unclear keeps direct forwarding. */
export async function probeSsh2BrowserEgress(
  connection: Pick<SshConnection, 'getClient'>
): Promise<TcpForwardingVerdict> {
  // Lazy: the probe ships with the managed tunnel's remote chunk; local browsing never reaches it.
  const { probeTcpForwarding } =
    await import('../../../ssh/port-forwarding/ssh-tcp-forwarding-probe')
  return await probeTcpForwarding(
    connection,
    EGRESS_PROBE_TARGET.port,
    EGRESS_PROBE_TIMEOUT_MS,
    EGRESS_PROBE_TARGET.host
  )
}

/** Probe over the same private stream as browsing. Only a definite SSH
 * channel policy refusal matches the ssh2 route's relay condition. */
export async function probeStdioBrowserEgress(
  open: (target: typeof EGRESS_PROBE_TARGET) => Promise<SystemSshCommandChannel>
): Promise<TcpForwardingVerdict | 'login-required' | 'mux-refusal'> {
  const channel = await open(EGRESS_PROBE_TARGET)
  try {
    await waitForChannelClose(channel, 'Browser SSH forward', EGRESS_PROBE_TIMEOUT_MS)
    return 'allowed'
  } catch (error) {
    if (!(error instanceof Error) || /host key verification failed/i.test(error.message)) {
      throw error
    }
    if (isAuthError(error)) {
      return 'login-required'
    }
    // A mux client receives the same answer for a policy refusal and a
    // closed probe port. Keep destination enforcement on the SSH channel.
    if (/stdio forwarding request failed: session open refused by peer/i.test(error.message)) {
      return 'mux-refusal'
    }
    if (
      !(error instanceof SystemSshCommandExitError) ||
      error.exitCode !== SYSTEM_SSH_TRANSPORT_EXIT_CODE
    ) {
      return 'unverifiable'
    }
    const [failure, extra] = error.stderr
      .split(/\r?\n/)
      .filter((line) => /^channel \d+: open failed: /.test(line))
    if (!failure || extra) {
      return 'unverifiable'
    }
    const reason = failure.split(': ', 3)[2]
    if (reason === 'administratively prohibited') {
      return 'refused'
    }
    return reason === 'connect failed' ? 'allowed' : 'unverifiable'
  }
}

export function probeSystemSshBrowserEgress(
  forward: Pick<SystemSshDynamicForwardProcess, 'localPort' | 'stderrTail' | 'process'>
): Promise<TcpForwardingVerdict> {
  const logOffset = forward.stderrTail().length
  const verdictOf = (): TcpForwardingVerdict | null => {
    const reason = lastChannelOpenFailure(forward.stderrTail().slice(logOffset))
    return reason === 'administratively-prohibited'
      ? 'refused'
      : reason === 'connect-failed'
        ? 'allowed'
        : null
  }
  return new Promise((resolve) => {
    let settled = false
    let grace: ReturnType<typeof setTimeout> | undefined
    const socket = new SystemSshSocksClientSocket(EGRESS_PROBE_TARGET, (signal) =>
      openConnectedSocket({ host: '127.0.0.1', port: forward.localPort }, signal)
    )
    const settle = (verdict: TcpForwardingVerdict): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      clearTimeout(grace)
      forward.process.stderr?.off('data', onLog)
      socket.destroy()
      resolve(verdict)
    }
    // Registered after the forward's own stderr reader, so its tail already holds this chunk.
    const onLog = (): void => {
      const verdict = verdictOf()
      if (verdict) {
        settle(verdict)
      }
    }
    const onDropped = (): void => {
      onLog()
      grace ??= setTimeout(() => settle(verdictOf() ?? 'unverifiable'), FAILURE_LOG_GRACE_MS)
    }
    const timer = setTimeout(() => settle(verdictOf() ?? 'unverifiable'), EGRESS_PROBE_TIMEOUT_MS)
    forward.process.stderr?.on('data', onLog)
    // ssh answers the SOCKS request only once the host opened the channel.
    socket.on('connect', () => settle('allowed'))
    // The dial is half-open: a dropped request arrives as `end`, not `close`.
    socket.on('end', onDropped)
    socket.on('error', onDropped)
    socket.on('close', onDropped)
  })
}
