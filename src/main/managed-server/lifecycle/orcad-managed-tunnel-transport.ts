// Fall back to the exec bridge when sshd refuses forwarding or standalone forward login fails.
import { OrcadStdioBridgePortForwardProvider } from './orcad-stdio-bridge-provider'
import { rememberOrcadTunnelTransport } from './orcad-tunnel-transport-memo'
import { OrcadStdioBridgeUnavailableError } from '../../orcad/diagnostics/orcad-host-unavailable'
import type { SshConnection } from '../../ssh/connection/ssh-connection'
import { SSH_CREDENTIAL_TIMEOUT_MS } from '../../ssh/connection/ssh-connection-timing'
import type {
  PortForwardStartOptions,
  SshPortForwardProvider,
  StartedPortForward
} from '../../ssh/port-forwarding/ssh-port-forward-provider'
import {
  checkForwardChannel,
  probeTcpForwarding,
  type ForwardChannelCheckOptions,
  type ForwardChannelVerdict,
  type TcpForwardingVerdict
} from '../../ssh/port-forwarding/ssh-tcp-forwarding-probe'
import { Ssh2PortForwardProvider } from '../../ssh/port-forwarding/ssh2-port-forward-provider'
import {
  silentSystemSshForwardBuildArgsOptions,
  SystemSshPortForwardProvider,
  systemSshForwardBuildArgsOptions
} from '../../ssh/port-forwarding/system-ssh-port-forward-provider'
import { buildSystemSshPortForwardArgs } from '../../ssh/system-transport/forwarding/system-ssh-forward-process'
import { reserveLocalForwardPort } from '../../ssh/system-transport/forwarding/system-ssh-forward-port-reservation'
import { cancelMuxedLocalForward } from '../../ssh/system-transport/forwarding/system-ssh-muxed-forward-cancel'
import type { SystemSshBuildArgsOptions } from '../../ssh/system-transport/system-ssh-args'
import { errorMessage } from '#shared/errors/error-message'

type OrcadManagedTunnelTransportDependencies = {
  forwards: SshPortForwardProvider[]
  /** Its login may ask, unlike the silent one in `forwards`. */
  askingForward: SshPortForwardProvider
  stdio: SshPortForwardProvider &
    Partial<Pick<OrcadStdioBridgePortForwardProvider, 'prepareFallback'>>
  probe: (conn: SshConnection, port: number) => Promise<TcpForwardingVerdict>
  checkForward: (
    forward: StartedPortForward,
    options: Pick<ForwardChannelCheckOptions, 'signal' | 'listenTimeoutMs' | 'onConnected'>
  ) => Promise<ForwardChannelVerdict>
  /** Release stale forwards left by earlier clients before binding the persisted port. */
  reserveLocalPort: (conn: SshConnection, options: PortForwardStartOptions) => Promise<unknown>
}

/** The forward must not ask for a second login when the bridge can reuse the command login. Without a shared login the bridge would ask once per socket, so the forward may ask. */
function managedTunnelForwardOptions(conn: SshConnection): SystemSshBuildArgsOptions {
  return conn.sharedLoginSocketPath() === null
    ? systemSshForwardBuildArgsOptions(conn)
    : silentSystemSshForwardBuildArgsOptions(conn)
}

type ForwardFailure = { failure: string; loginFailed: boolean; inconclusive?: boolean }

export class OrcadManagedTunnelTransportProvider implements SshPortForwardProvider {
  // Reconnect may change sshd or authentication; scope fallback by transport generation.
  private readonly bridgedGenerations = new WeakMap<SshConnection, number>()
  // Outlives a successful answer too, so no tunnel rebuild asks again.
  private readonly askedGenerations = new WeakMap<SshConnection, number>()

  constructor(
    private readonly dependencies: OrcadManagedTunnelTransportDependencies = {
      forwards: [
        new Ssh2PortForwardProvider(),
        new SystemSshPortForwardProvider(managedTunnelForwardOptions)
      ],
      askingForward: new SystemSshPortForwardProvider(),
      stdio: new OrcadStdioBridgePortForwardProvider(),
      probe: probeTcpForwarding,
      checkForward: checkForwardChannel,
      reserveLocalPort: reserveManagedTunnelLocalPort
    }
  ) {}

  canHandle(conn: SshConnection): boolean {
    return this.dependencies.forwards.some((provider) => provider.canHandle(conn))
  }

  async start(conn: SshConnection, options: PortForwardStartOptions): Promise<StartedPortForward> {
    const { forwards, probe } = this.dependencies
    // Replies from a replaced transport cannot decide the new generation's route.
    const generation = conn.getConnectGeneration()
    if (this.bridgedGenerations.get(conn) === generation) {
      return this.startBridge(conn, options, generation)
    }
    // Unverifiable probes do not prove forwarding refusal.
    if ((await probe(conn, options.remotePort)) === 'refused') {
      return this.startBridge(conn, options, generation)
    }
    const forward = forwards.find((provider) => provider.canHandle(conn))
    if (!forward) {
      throw new Error('SSH connection is not established')
    }
    const silent = conn.sharedLoginSocketPath() !== null
    await this.reserveFixedLocalPort(conn, options)
    const outcome = await this.startForward(forward, conn, options)
    if (!('failure' in outcome)) {
      return outcome
    }
    console.warn(`[ssh] Managed Orca server tunnel takes the stdio bridge: ${outcome.failure}`)
    try {
      return await this.startBridge(
        conn,
        options,
        generation,
        outcome.failure,
        outcome.inconclusive
      )
    } catch (error) {
      if (silent && outcome.loginFailed && error instanceof OrcadStdioBridgeUnavailableError) {
        return this.startAskingForward(conn, options, generation, error)
      }
      throw error
    }
  }

  /** Without a bridge, only a login that may ask is left. */
  private async startAskingForward(
    conn: SshConnection,
    options: PortForwardStartOptions,
    generation: number,
    bridgeError: OrcadStdioBridgeUnavailableError
  ): Promise<StartedPortForward> {
    if (
      conn.getConnectGeneration() !== generation ||
      this.askedGenerations.get(conn) === generation
    ) {
      throw bridgeError
    }
    this.askedGenerations.set(conn, generation)
    const outcome = await this.startForward(
      this.dependencies.askingForward,
      conn,
      options,
      SSH_CREDENTIAL_TIMEOUT_MS
    )
    if ('failure' in outcome) {
      console.warn(`[ssh] Managed Orca server tunnel could not log in: ${outcome.failure}`)
      throw bridgeError
    }
    // A rebuild tries the silent login first: the answer may have reached an SSH agent.
    this.bridgedGenerations.delete(conn)
    return outcome
  }

  private async startForward(
    forward: SshPortForwardProvider,
    conn: SshConnection,
    options: PortForwardStartOptions,
    listenTimeoutMs?: number
  ): Promise<StartedPortForward | ForwardFailure> {
    // Capture exits before manager ownership; abandoned forwards must not close replacement bridges.
    const exits: string[] = []
    // A forward that exits can never listen; stop waiting on its login.
    const exited = new AbortController()
    let abandoned = false
    let handedOff = false
    let started: StartedPortForward
    try {
      started = await forward.start(conn, {
        ...options,
        onUnexpectedClose: (entry, reason) => {
          if (abandoned) {
            return
          }
          exits.push(reason.kind === 'unexpected-exit' ? (reason.detail ?? 'exited') : 'closed')
          exited.abort()
          // Startup still owns a failed login and can switch to a bridge.
          // Later failures must invalidate the binding the manager retained.
          if (handedOff) {
            options.onUnexpectedClose?.(entry, reason)
          }
        }
      })
    } catch (error) {
      abandoned = true
      return { failure: errorMessage(error), loginFailed: true }
    }
    // System SSH listens locally before requesting a host channel; listener readiness proves no route.
    const probe = started.beginReadinessCheck?.()
    let verdict: ForwardChannelVerdict
    let unverifiedLogin: boolean
    let muxRefused: boolean
    try {
      verdict = await this.dependencies.checkForward(started, {
        signal: exited.signal,
        listenTimeoutMs,
        onConnected: probe?.onConnected
      })
      // Keep the probe selected until its login check has settled as well.
      unverifiedLogin =
        verdict === 'unverifiable' &&
        started.logsInPerChannel === true &&
        !(await started.hasAuthenticatedLogin?.())
      muxRefused =
        verdict === 'unverifiable' && started.lastChannelOpenFailure?.() === 'mux-refused'
    } finally {
      probe?.dispose()
    }
    if (verdict === 'login-failed' || unverifiedLogin) {
      abandoned = true
      await started.close()
      return {
        failure:
          verdict === 'login-failed'
            ? 'the SSH forward login failed'
            : 'the SSH forward channel did not answer',
        loginFailed: verdict === 'login-failed',
        inconclusive: unverifiedLogin
      }
    }
    // Prefer ssh's exit reason over a generic listener failure before handing off a dead forward.
    const failure =
      verdict === 'refused'
        ? 'sshd refused the forward channel'
        : (exits[0] ??
          (verdict === 'not-listening'
            ? 'the forward never listened (its own login did not finish)'
            : null))
    if (failure === null) {
      const bridged = muxRefused && (await this.installBridgeFallback(conn, options, started))
      handedOff = true
      rememberOrcadTunnelTransport(options.connectionId, bridged ? 'stdio_bridge' : 'tcp_forward')
      return started
    }
    abandoned = true
    await started.close()
    return { failure, loginFailed: verdict === 'not-listening' && exits.length > 0 }
  }

  // A generic mux refusal proves neither sshd policy nor that orcad is up.
  // Switch only this managed binding, and only for a confirmed working route.
  private async installBridgeFallback(
    conn: SshConnection,
    options: PortForwardStartOptions,
    forward: StartedPortForward
  ): Promise<boolean> {
    const { stdio } = this.dependencies
    if (!stdio.prepareFallback || !forward.installSocketRoute || !stdio.canHandle(conn)) {
      return false
    }
    const generation = conn.getConnectGeneration()
    const current = () =>
      conn.getConnectGeneration() === generation && forward.isLive?.(conn) === true
    let route: 'pending' | 'bridge' | 'retry-direct' | 'direct' = 'pending'
    const onOpenFailure = (): void => {
      // Only future sockets and unopened entries in the bridge queue may retry.
      if (route === 'bridge' && current()) {
        route = 'retry-direct'
        rememberOrcadTunnelTransport(options.connectionId, 'tcp_forward')
      }
    }
    const candidate = await stdio
      .prepareFallback(conn, options, onOpenFailure)
      .catch(() => undefined)
    if (!current()) {
      candidate?.dispose()
      await forward.close()
      throw new Error('SSH connection is no longer current')
    }
    if (!candidate) {
      return false
    }
    // Reuse the original listener. Even a successful destination check cannot
    // guarantee that we could bind the same fixed port a second time.
    if (candidate.ready) {
      route = 'bridge'
    }
    forward.installSocketRoute({
      dispose: candidate.dispose,
      accept: async (socket) => {
        if (current() && route === 'retry-direct') {
          route = 'direct'
          return false
        }
        if (current() && route === 'direct') {
          const failure = forward.lastChannelOpenFailure?.()
          if (!failure || failure === 'connect-failed') {
            return false
          }
        }
        const available = route === 'bridge' || (current() && (await candidate.recheck()))
        if (socket.destroyed || !current()) {
          socket.destroy()
          return true
        }
        if (!available) {
          return false
        }
        if (route !== 'bridge') {
          route = 'bridge'
          rememberOrcadTunnelTransport(options.connectionId, 'stdio_bridge')
        }
        if (await candidate.accept(socket)) {
          return true
        }
        if (!current() || socket.destroyed) {
          socket.destroy()
          return true
        }
        route = 'direct'
        return false
      }
    })
    return candidate.ready
  }

  private async startBridge(
    conn: SshConnection,
    options: PortForwardStartOptions,
    generation: number,
    forwardFailure = 'this SSH host refuses TCP forwarding',
    inconclusive = false
  ): Promise<StartedPortForward> {
    // An inconclusive probe rules out handing off this listener, but not
    // trying a fresh verified forward if the bridge never came up.
    if (!inconclusive) {
      this.bridgedGenerations.set(conn, generation)
    }
    if (!this.dependencies.stdio.canHandle(conn)) {
      throw new Error(
        `The tunnel to this host’s Orca server has no route: ${forwardFailure}, and there is no stdio bridge.`
      )
    }
    // Closed/orphaned ssh -L processes may still hold the persisted port.
    await this.reserveFixedLocalPort(conn, options)
    const started = await this.dependencies.stdio.start(conn, options)
    if (inconclusive && conn.getConnectGeneration() === generation) {
      this.bridgedGenerations.set(conn, generation)
    }
    rememberOrcadTunnelTransport(options.connectionId, 'stdio_bridge')
    return started
  }

  private async reserveFixedLocalPort(
    conn: SshConnection,
    options: PortForwardStartOptions
  ): Promise<void> {
    if (options.localPort !== 0) {
      await this.dependencies.reserveLocalPort(conn, options)
    }
  }
}

/** Cancel only Orca's persisted forward spec, preserving the user's ControlMaster and other forwards. */
export function reserveManagedTunnelLocalPort(
  conn: SshConnection,
  options: PortForwardStartOptions
): Promise<number> {
  if (!conn.usesSystemSshTransport()) {
    return reserveLocalForwardPort(options.localPort)
  }
  const buildArgsOptions = managedTunnelForwardOptions(conn)
  const orphanArgs = buildSystemSshPortForwardArgs(
    conn.getTarget(),
    options.localPort,
    options.remoteHost,
    options.remotePort,
    buildArgsOptions
  )
  return reserveLocalForwardPort(options.localPort, orphanArgs, () =>
    cancelMuxedLocalForward(
      conn.getTarget(),
      options.localPort,
      options.remoteHost,
      options.remotePort,
      buildArgsOptions
    )
  )
}
