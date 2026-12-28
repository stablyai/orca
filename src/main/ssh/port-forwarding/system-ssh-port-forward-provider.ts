import { StringDecoder } from 'node:string_decoder'
import { errorMessage } from '#shared/errors/error-message'
import { isAuthError } from '../connection/reconnect/ssh-reconnect-error-classification'
import type { SshConnection } from '../connection/ssh-connection'
import { controlSocketExists } from '../system-transport/ssh-control-socket'
import type { SystemSshBuildArgsOptions } from '../system-transport/system-ssh-args'
import {
  startSystemSshPortForwardProcess,
  systemSshForwardError
} from '../system-transport/forwarding/system-ssh-forward-process'
import {
  findLiveControlMaster,
  type LiveControlMaster,
  startMuxedLocalForward
} from '../system-transport/forwarding/system-ssh-muxed-forward'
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

class RefusedSystemSshLoginError extends Error {}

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
    onLateRefusal = options.onUnexpectedClose
  ): Promise<StartedPortForward> {
    const forward = await startSystemSshPortForwardProcess(
      conn.getTarget(),
      options.localPort,
      options.remoteHost,
      options.remotePort,
      buildArgsOptions
    )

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
    // A jump host's refusal is not the last line, so read all of it.
    const loginRefused = (): boolean => isAuthError(new Error(stderr))
    await forward.waitForStartup().catch((error: unknown) => {
      throw loginRefused() ? new RefusedSystemSshLoginError(errorMessage(error)) : error
    })

    const entry = forwardEntry(options, forward.localPort)

    forward.process.once('exit', (code) => {
      forward.process.stderr?.off('data', onStderr)
      stderr += stderrDecoder.end()
      const report = loginRefused() ? onLateRefusal : options.onUnexpectedClose
      report?.(entry, {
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
    if (!(await mayShareLogin(conn))) {
      return super.start(conn, options)
    }
    let current: StartedPortForward
    let closed = false
    let replacing: Promise<void> | undefined
    // A jump host can refuse the silent login long after start() returned it.
    const replaceLogin = async (entry: StartedPortForward['entry']): Promise<void> => {
      const liveMaster = await findCommandMaster(conn)
      if (closed) {
        return
      }
      const samePort: PortForwardStartOptions = {
        ...options,
        localPort: entry.localPort,
        onUnexpectedClose: (_, laterReason) => options.onUnexpectedClose?.(entry, laterReason)
      }
      const joined = liveMaster && (await joinMaster(liveMaster, samePort))
      if (joined) {
        current = joined
      } else if (!closed) {
        current = await super.start(conn, samePort)
      }
    }
    try {
      current = await this.startOwnLogin(
        conn,
        options,
        silentSystemSshForwardBuildArgsOptions(conn),
        (entry) => {
          if (closed) {
            return
          }
          replacing = replaceLogin(entry)
            .catch((error: unknown) =>
              options.onUnexpectedClose?.(entry, {
                kind: 'unexpected-exit',
                detail: errorMessage(error)
              })
            )
            .finally(() => {
              replacing = undefined
            })
        }
      )
    } catch (error) {
      if (error instanceof Error && error.cause === 'EADDRINUSE') {
        throw error
      }
      const master =
        error instanceof RefusedSystemSshLoginError ? await findCommandMaster(conn) : null
      return (master && (await joinMaster(master, options))) ?? super.start(conn, options)
    }
    return {
      entry: current.entry,
      isLive: (liveConn) => !replacing && current.isLive?.(liveConn) !== false,
      replacing: () => replacing,
      close: async () => {
        closed = true
        await replacing
        await current.close()
      },
      dispose: () => {
        closed = true
        if (replacing) {
          void replacing.then(() => current.dispose())
        } else {
          current.dispose()
        }
      }
    }
  }
}

/** Whether commands may ride a live login, judged without starting ssh. */
async function mayShareLogin(conn: SshConnection): Promise<boolean> {
  const { disableControlMaster, resolvedConfig } = conn.getSystemSshBuildArgsOptions()
  if (disableControlMaster) {
    return false
  }
  const userSocket = resolvedConfig?.controlPath
  const socket = conn.sharedLoginSocketPath()
  if (socket !== null && socket !== userSocket) {
    return controlSocketExists(socket)
  }
  // Only ssh can tell which socket the user's own ControlPath names here, so a refusal asks it.
  return (
    process.platform !== 'win32' &&
    conn.getTarget().systemSshConnectionReuse !== false &&
    Boolean(userSocket)
  )
}

/** Whether commands can run now without a new login, which could prompt. Without a persistent shared login, a managed tunnel's forward may ask. */
export async function hasLiveSharedLogin(conn: SshConnection): Promise<boolean> {
  return (
    conn.sharedLoginSocketPath() !== null &&
    (await mayShareLogin(conn)) &&
    (await findCommandMaster(conn)) !== null
  )
}

function findCommandMaster(conn: SshConnection): Promise<LiveControlMaster | null> {
  return findLiveControlMaster(conn.getTarget(), conn.getSystemSshBuildArgsOptions())
}

async function joinMaster(
  master: LiveControlMaster,
  options: PortForwardStartOptions
): Promise<StartedPortForward | null> {
  const { localPort, remoteHost, remotePort } = options
  const muxed = await startMuxedLocalForward(master, localPort, remoteHost, remotePort)
  return (
    muxed && {
      entry: forwardEntry(options, muxed.localPort),
      isLive: muxed.isUp,
      close: muxed.close,
      dispose: () => void muxed.close()
    }
  )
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
