import { StringDecoder } from 'node:string_decoder'
import { isAuthError } from '../connection/reconnect/ssh-reconnect-error-classification'
import type { SshConnection } from '../connection/ssh-connection'
import type { SystemSshBuildArgsOptions } from '../system-transport/system-ssh-args'
import {
  startSystemSshPortForwardProcess,
  systemSshForwardError
} from '../system-transport/forwarding/system-ssh-forward-process'
import {
  findLiveControlMaster,
  startMuxedLocalForward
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

/** A login that fails at once instead of asking, for a forward that can use the commands' login. */
export function silentSystemSshForwardBuildArgsOptions(
  conn: SshConnection
): SystemSshBuildArgsOptions {
  const options = systemSshForwardBuildArgsOptions(conn)
  return {
    ...options,
    nonInteractive: true,
    // `sshPath` marks a host with an `-sk` identity; any other host's ssh may predate the option.
    skipSecurityKeys: options.sshPath !== undefined,
    // A jump host's ssh inherits this but not BatchMode. An empty askpass asks nowhere; `never` would ask on a terminal.
    env: { SSH_ASKPASS: '', SSH_ASKPASS_REQUIRE: 'force' }
  }
}

// A login through a jump host can take seconds to be refused; a forward that listens sooner starts sooner.
const LOGIN_REFUSAL_GRACE_MS = 5_000

export class SystemSshPortForwardProvider implements SshPortForwardProvider {
  constructor(private readonly buildArgsOptions = systemSshForwardBuildArgsOptions) {}

  canHandle(conn: SshConnection): boolean {
    return conn.getClient() === null && conn.usesSystemSshTransport()
  }

  start(conn: SshConnection, options: PortForwardStartOptions): Promise<StartedPortForward> {
    return this.startOwnLogin(conn, options, this.buildArgsOptions(conn))
  }

  protected async startOwnLogin(
    conn: SshConnection,
    options: PortForwardStartOptions,
    buildArgsOptions: SystemSshBuildArgsOptions,
    graceMs?: number,
    cancelMuxedForward?: () => Promise<boolean>
  ): Promise<StartedPortForward> {
    const forward = await startSystemSshPortForwardProcess(
      conn.getTarget(),
      options.localPort,
      options.remoteHost,
      options.remotePort,
      buildArgsOptions,
      undefined,
      cancelMuxedForward
    )

    await forward.waitForStartup(graceMs)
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

    const entry = forwardEntry(options, forward.localPort)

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

/** Forwards the user opens. A host may refuse a login that cannot ask; the forward then joins the
 *  live login its commands share. Managed tunnels have their own bridge for that. */
export class SharedLoginPortForwardProvider extends SystemSshPortForwardProvider {
  override async start(
    conn: SshConnection,
    options: PortForwardStartOptions
  ): Promise<StartedPortForward> {
    const { localPort, remoteHost, remotePort } = options
    const target = conn.getTarget()
    const commandOptions = conn.getSystemSshBuildArgsOptions()
    const master = await findLiveControlMaster(target, commandOptions)
    if (!master) {
      return super.start(conn, options)
    }
    try {
      return await this.startOwnLogin(
        conn,
        options,
        silentSystemSshForwardBuildArgsOptions(conn),
        LOGIN_REFUSAL_GRACE_MS,
        () => cancelMuxedLocalForward(target, localPort, remoteHost, remotePort, commandOptions)
      )
    } catch (error) {
      if (!(error instanceof Error) || !isAuthError(error)) {
        throw error
      }
    }
    const muxed = await startMuxedLocalForward(master, localPort, remoteHost, remotePort)
    return muxed
      ? {
          entry: forwardEntry(options, muxed.localPort),
          isLive: muxed.isUp,
          close: muxed.close,
          dispose: () => void muxed.close()
        }
      : super.start(conn, options)
  }
}

function forwardEntry(
  options: PortForwardStartOptions,
  localPort: number
): StartedPortForward['entry'] {
  const { id, connectionId, remoteHost, remotePort, label } = options
  return { id, connectionId, localPort, remoteHost, remotePort, label }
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
