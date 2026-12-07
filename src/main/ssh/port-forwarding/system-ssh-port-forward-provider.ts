import { StringDecoder } from 'node:string_decoder'
import type { SshConnection } from '../connection/ssh-connection'
import type { SystemSshBuildArgsOptions } from '../system-transport/system-ssh-args'
import {
  startSystemSshPortForwardProcess,
  systemSshForwardError
} from '../system-transport/forwarding/system-ssh-forward-process'
import {
  isSystemSshAuthFailure,
  tryStartMuxedSystemSshPortForward
} from '../system-transport/forwarding/system-ssh-muxed-forward'
import { cancelMuxedLocalForward } from '../system-transport/forwarding/system-ssh-muxed-forward-cancel'
import type {
  ForwardChannelOpenFailure,
  PortForwardStartOptions,
  SshPortForwardProvider,
  StartedPortForward
} from './ssh-port-forward-provider'

/** Keep spawn options aligned with orphan-recovery argv matching. */
export function systemSshForwardBuildArgsOptions(conn: SshConnection): SystemSshBuildArgsOptions {
  // The managed tunnel reads the channel answer from stderr (lastChannelOpenFailure).
  return { ...conn.getSystemSshBuildArgsOptions(), logChannelFailures: true }
}

// Wait longer for standalone auth failures on high-RTT / ProxyJump hosts before falling back to ControlMaster.
const MUXED_FALLBACK_STARTUP_WAIT_MS = 5_000

export type SystemSshPortForwardProviderOptions = {
  allowMuxedFallback?: boolean
}

export class SystemSshPortForwardProvider implements SshPortForwardProvider {
  constructor(private readonly providerOptions: SystemSshPortForwardProviderOptions = {}) {}

  canHandle(conn: SshConnection): boolean {
    return conn.getClient() === null && conn.usesSystemSshTransport()
  }

  async start(conn: SshConnection, options: PortForwardStartOptions): Promise<StartedPortForward> {
    const target = conn.getTarget()
    const allowMuxedFallback = this.providerOptions.allowMuxedFallback === true
    const cancelMuxedForward =
      allowMuxedFallback && options.localPort !== 0
        ? () =>
            cancelMuxedLocalForward(
              target,
              options.localPort,
              options.remoteHost,
              options.remotePort,
              conn.getSystemSshBuildArgsOptions()
            )
        : undefined
    let forward: Awaited<ReturnType<typeof startSystemSshPortForwardProcess>> | null = null
    try {
      forward = await startSystemSshPortForwardProcess(
        target,
        options.localPort,
        options.remoteHost,
        options.remotePort,
        systemSshForwardBuildArgsOptions(conn),
        undefined,
        cancelMuxedForward
      )
      await forward.waitForStartup(allowMuxedFallback ? MUXED_FALLBACK_STARTUP_WAIT_MS : undefined)
    } catch (error) {
      forward?.dispose()
      if (!allowMuxedFallback || !isSystemSshAuthFailure(error)) {
        throw error
      }
      let entry: StartedPortForward['entry'] | null = null
      const muxed = await tryStartMuxedSystemSshPortForward(
        target,
        options.localPort,
        options.remoteHost,
        options.remotePort,
        {
          buildArgsOptions: conn.getSystemSshBuildArgsOptions(),
          onUnexpectedClose: (detail) => {
            if (entry) {
              options.onUnexpectedClose?.(entry, { kind: 'unexpected-exit', detail })
            }
          }
        }
      )
      if (!muxed) {
        throw error
      }
      entry = {
        id: options.id,
        connectionId: options.connectionId,
        localPort: muxed.localPort,
        remoteHost: options.remoteHost,
        remotePort: options.remotePort,
        label: options.label
      }
      return {
        entry,
        lastChannelOpenFailure: () => null,
        close: muxed.close,
        dispose: muxed.dispose
      }
    }
    // Bound lifetime stderr while retaining its newest failure detail; chatty sshd must not grow memory indefinitely.
    const MAX_STDERR_TAIL_BYTES = 64 * 1024
    let stderr = ''
    const stderrDecoder = new StringDecoder('utf8')
    const onStderr = (chunk: Buffer): void => {
      stderr += stderrDecoder.write(chunk)
      if (stderr.length > MAX_STDERR_TAIL_BYTES) {
        stderr = stderr.slice(-MAX_STDERR_TAIL_BYTES)
      }
    }
    forward.process.stderr?.on('data', onStderr)

    const entry = {
      id: options.id,
      connectionId: options.connectionId,
      localPort: forward.localPort,
      remoteHost: options.remoteHost,
      remotePort: options.remotePort,
      label: options.label
    }

    forward.process.once('exit', (code) => {
      forward.process.stderr?.off('data', onStderr)
      stderr += stderrDecoder.end()
      options.onUnexpectedClose?.(entry, {
        kind: 'unexpected-exit',
        detail: systemSshForwardError(code, stderr, forward.localPort).message
      })
    })

    return {
      entry,
      lastChannelOpenFailure: () => lastChannelOpenFailure(stderr),
      close: async () => {
        try {
          await forward.close()
        } finally {
          forward.process.stderr?.off('data', onStderr)
        }
      },
      dispose: () => {
        forward.process.stderr?.off('data', onStderr)
        forward.dispose()
      }
    }
  }
}

// OpenSSH logs each refused direct-tcpip open as `channel N: open failed: <reason>: <message>`.
const CHANNEL_OPEN_FAILED = /open failed: (administratively prohibited|connect failed)/g

export function lastChannelOpenFailure(stderr: string): ForwardChannelOpenFailure | null {
  const reason = [...stderr.matchAll(CHANNEL_OPEN_FAILED)].at(-1)?.[1]
  return reason === undefined
    ? null
    : reason === 'connect failed'
      ? 'connect-failed'
      : 'administratively-prohibited'
}
