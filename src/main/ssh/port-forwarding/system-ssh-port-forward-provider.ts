import { StringDecoder } from 'node:string_decoder'
import { errorMessage } from '#shared/errors/error-message'
import type { SshTarget } from '#shared/remote-runtime/ssh/ssh-types'
import { isAuthError } from '../connection/reconnect/ssh-reconnect-error-classification'
import type { SshConnection } from '../connection/ssh-connection'
import { controlSocketExists } from '../system-transport/ssh-control-socket'
import {
  disablesSshConnectionReuse,
  refreshSystemSshTrust,
  silentSystemSshLoginOptions,
  type SystemSshBuildArgsOptions
} from '../system-transport/system-ssh-args'
import { openSystemSshForwardChannel } from '../system-transport/system-ssh-command'
import { waitForChannelClose } from '../system-transport/system-ssh-operation-lifecycle'
import { SSH_CREDENTIAL_TIMEOUT_MS } from '../connection/ssh-connection-timing'
import { startChannelPortForward } from './ssh2-port-forward-provider'
import {
  askControlMaster,
  type ControlMasterSocket
} from '../system-transport/forwarding/system-ssh-muxed-forward-cancel'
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
  return silentSystemSshLoginOptions(systemSshForwardBuildArgsOptions(conn))
}

class RefusedSystemSshLoginError extends Error {}

type ForwardAttempt = {
  failure: ForwardChannelOpenFailure | null
  master?: ControlMasterSocket
  authenticated?: Promise<boolean>
}

/** The server may accept a socket before its client's connect event. Hold
 * candidates only until we know the probe's exact loopback source port. */
class ForwardReadiness {
  private readonly pending = new Map<number, ForwardAttempt>()
  private port?: number
  attempt?: ForwardAttempt

  accept(peerPort: number | undefined, attempt: ForwardAttempt): boolean {
    if (peerPort === undefined || this.attempt) {
      return false
    }
    if (this.port === undefined) {
      this.pending.set(peerPort, attempt)
      return true
    }
    if (this.port !== peerPort) {
      return false
    }
    this.attempt = attempt
    return true
  }

  identify(port: number): void {
    this.port = port
    this.attempt = this.pending.get(port)
    this.pending.clear()
  }
}

/** Never resolve a user socket or start a new login to explain a failed channel. */
function checkForwardLogin(attempt: ForwardAttempt): Promise<boolean> {
  attempt.authenticated ??= attempt.master
    ? askControlMaster(attempt.master, 'check').then((result) => result !== null)
    : Promise.resolve(false)
  return attempt.authenticated
}

function forwardAttemptFailure(stderr: string): ForwardChannelOpenFailure | null {
  if (
    isAuthError(new Error(stderr)) ||
    /host key verification failed|connection closed before login/i.test(stderr)
  ) {
    return 'login-failed'
  }
  return lastChannelOpenFailure(stderr)
}

async function needsForwardLoginProbe(
  target: SshTarget,
  login: SystemSshBuildArgsOptions,
  owner: 'user' | 'managed'
): Promise<boolean> {
  if (owner === 'managed') {
    // Managed startup checks the actual channel before handoff.
    return (
      (await refreshSystemSshTrust(login, login.sessionSignal))?.currentKnownHosts?.changed === true
    )
  }
  const { sshPath, loginSocket, sessionSignal } = login
  if (!sshPath || !loginSocket || disablesSshConnectionReuse(target, login)) {
    return true
  }
  const current = await refreshSystemSshTrust(login, sessionSignal)
  if (current?.currentKnownHosts?.changed) {
    return true
  }
  // A direct forward needs no exec slot on the already admitted master.
  const result = await askControlMaster(
    { sshPath, controlPath: loginSocket },
    'check',
    [],
    sessionSignal
  )
  sessionSignal?.throwIfAborted()
  return result === null
}

/** A preflight -G cannot constrain a later -L. Keep the requested listener
 * under Orca's ownership and recheck each new channel, even on a live master. */
async function startReroutedForward(
  conn: SshConnection,
  options: PortForwardStartOptions,
  login: SystemSshBuildArgsOptions,
  owner: 'user' | 'managed'
): Promise<StartedPortForward> {
  const target = conn.getTarget()
  if (await needsForwardLoginProbe(target, login, owner)) {
    const probe = await openSystemSshForwardChannel(target, 'probe', login)
    await waitForChannelClose(probe, 'System SSH port forward', SSH_CREDENTIAL_TIMEOUT_MS)
  }
  login.sessionSignal?.throwIfAborted()
  let latest: ForwardAttempt | undefined
  let readiness: ForwardReadiness | undefined
  const selectedAttempt = () => (readiness ? readiness.attempt : latest)
  const destination = { host: options.remoteHost, port: options.remotePort }
  const isCurrent = (live: SshConnection) =>
    !login.sessionSignal?.aborted &&
    live.getSystemSshBuildArgsOptions().hostKeyPolicy === login.hostKeyPolicy
  const forward = await startChannelPortForward(
    options,
    async (signal, retire, peerPort) => {
      if (!isCurrent(conn)) {
        throw new Error('SSH connection is no longer current')
      }
      const attempt: ForwardAttempt = { failure: null }
      const readinessProbe = readiness?.accept(peerPort, attempt)
      latest = attempt
      const loginFailed = (): void => {
        // A slow socket check cannot retire a successor's listener.
        attempt.failure = 'login-failed'
        if (isCurrent(conn) && !readiness && latest === attempt) {
          retire('The SSH forward could not establish a login. Reconnect to the host.')
        }
      }
      // The service may remain quiet after sshd opens the probe stream.
      // Observe only the startup channel, then restore normal logging.
      const onConfirmed = (): void => {
        attempt.authenticated = Promise.resolve(true)
      }
      // A rejected trust refresh closes only this socket, before login.
      const channel = await openSystemSshForwardChannel(
        target,
        destination,
        login,
        signal,
        readinessProbe ? { onConfirmed } : undefined
      )
      if (!isCurrent(conn) || signal.aborted) {
        channel.close()
        throw new Error('SSH connection is no longer current')
      }
      let stderr = ''
      channel.stderr.on('data', (chunk: Buffer) => {
        stderr = (stderr + chunk.toString()).slice(-4096)
        attempt.failure = forwardAttemptFailure(stderr)
        // ControlMaster=auto also permits a standalone login at an expired
        // path. Only an actual mux reply ties this failure to the master.
        if (
          channel._forwardMaster &&
          /^(?:Stdio forwarding request failed|Master refused stdio forwarding request): /m.test(
            stderr
          )
        ) {
          attempt.master = channel._forwardMaster
          attempt.failure ??= 'mux-refused'
        }
      })
      channel.once('close', (code: number | null) => {
        if (channel._closeRequested || signal.aborted || !isCurrent(conn)) {
          return
        }
        if (attempt.failure === 'login-failed') {
          return
        }
        if (code === 0 || channel.readableDidRead || /channel \d+: open failed:/i.test(stderr)) {
          onConfirmed()
          return
        }
        if (!attempt.master) {
          return
        }
        // Only a confirmed loss of the shared login retires the listener.
        void checkForwardLogin(attempt).then((alive) => {
          if (!alive) {
            loginFailed()
          }
        })
      })
      return channel
    },
    isCurrent
  )
  if (!isCurrent(conn)) {
    await forward.close()
    throw new Error('SSH connection is no longer current')
  }
  return {
    ...forward,
    logsInPerChannel: true,
    beginReadinessCheck: () => {
      const check = new ForwardReadiness()
      readiness = check
      return {
        onConnected: (port) => check.identify(port),
        dispose: () => {
          if (readiness === check) {
            readiness = undefined
          }
        }
      }
    },
    lastChannelOpenFailure: () => selectedAttempt()?.failure ?? null,
    hasAuthenticatedLogin: async () => {
      const attempt = selectedAttempt()
      return (
        !!attempt &&
        (await checkForwardLogin(attempt)) &&
        attempt.failure !== 'login-failed' &&
        attempt.failure !== 'administratively-prohibited' &&
        selectedAttempt() === attempt &&
        forward.isLive?.(conn) === true
      )
    }
  }
}

export class SystemSshPortForwardProvider implements SshPortForwardProvider {
  constructor(private readonly buildArgsOptions = systemSshForwardBuildArgsOptions) {}

  canHandle(conn: SshConnection): boolean {
    return conn.getClient() === null && conn.usesSystemSshTransport()
  }

  start(conn: SshConnection, options: PortForwardStartOptions): Promise<StartedPortForward> {
    const login = this.buildArgsOptions(conn)
    return login.hostKeyPolicy
      ? startReroutedForward(conn, options, login, 'managed')
      : this.startOwnLogin(conn, options, login)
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
    const login = systemSshForwardBuildArgsOptions(conn)
    if (login.hostKeyPolicy) {
      return startReroutedForward(conn, options, login, 'user')
    }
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
  const { disableControlMaster, resolvedConfig, hostKeyPolicy } =
    conn.getSystemSshBuildArgsOptions()
  if (disableControlMaster) {
    return false
  }
  const userSocket = hostKeyPolicy ? undefined : resolvedConfig?.controlPath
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
