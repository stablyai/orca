import { StringDecoder } from 'node:string_decoder'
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
import { terminateSystemSsh } from '../system-transport/system-ssh-termination'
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

// Only a login that got in listens; a jump host can take longer than this to refuse one that did not.
const SILENT_LOGIN_LISTEN_TIMEOUT_MS = 5_000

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
    listenerTimeoutMs?: number
  ): Promise<StartedPortForward> {
    const forward = await startSystemSshPortForwardProcess(
      conn.getTarget(),
      options.localPort,
      options.remoteHost,
      options.remotePort,
      buildArgsOptions
    )

    try {
      await forward.waitForStartup(listenerTimeoutMs)
    } catch (error) {
      // It may still be logging in, when a plain SIGTERM orphans a jump host's ssh.
      terminateSystemSsh(forward.process)
      throw error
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
    const master = await findLiveControlMaster(
      conn.getTarget(),
      conn.getSystemSshBuildArgsOptions()
    )
    if (!master) {
      return super.start(conn, options)
    }
    try {
      return await this.startOwnLogin(
        conn,
        options,
        silentSystemSshForwardBuildArgsOptions(conn),
        SILENT_LOGIN_LISTEN_TIMEOUT_MS
      )
    } catch {
      // ssh words a refusal differently for each hop; the live login decides, and a busy port fails there too.
    }
    const { localPort, remoteHost, remotePort } = options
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
