import type { DirectSshAuthority, SshProviderEpoch } from '#shared/remote-runtime/ssh/ssh-types'
import type { SshConnection } from '../../../ssh/connection/ssh-connection'
import type { SshExecLoginOptions } from '../../../ssh/connection/ssh-exec-options'
import type { SshConnectionManager } from '../../../ssh/connection/ssh-connection-manager'
import type { Client as SshClient, ClientChannel } from 'ssh2'
import type { BrowserNetworkTunnelOpen } from '#shared/browser/network/tunnels/browser-network-tunnel-protocol'
import {
  loadHostProxyEnvironment,
  readSshHostProxyEnvironment
} from '../../../ssh/remote-host/ssh-host-proxy-environment'
import {
  startSystemSshDynamicForwardProcess,
  type SystemSshDynamicForwardProcess
} from '../../../ssh/system-transport/forwarding/system-ssh-dynamic-forward-process'
import { openSystemSshForwardChannel } from '../../../ssh/system-transport/system-ssh-command'
import {
  silentSystemSshForwardBuildArgsOptions,
  systemSshForwardBuildArgsOptions
} from '../../../ssh/port-forwarding/system-ssh-port-forward-provider'
import {
  SSH_CREDENTIAL_TIMEOUT_MS,
  startSshOperationTimeout
} from '../../../ssh/connection/ssh-connection-timing'
import type { SystemSshCredentialWait } from '../../../ssh/system-transport/system-ssh-askpass'
import {
  BROWSER_NETWORK_TUNNEL_CONNECT_TIMEOUT_MS,
  type BrowserNetworkTunnelSocket
} from '../tunnels/browser-network-tunnel-stream-state'
import { BrowserNetworkDeferredSocket } from './browser-network-deferred-socket'
import { browserNetworkExecutionHostKey } from '#shared/browser/client-hosting/browser-network-execution-host'
import type {
  BrowserNetworkExecutionRoute,
  BrowserNetworkExecutionRouteContext
} from './browser-network-execution-route-contract'
import { openConnectedSocket } from '../tunnels/browser-network-connected-socket'
import { selectBrowserNetworkTunnelProxy } from '../tunnels/browser-network-tunnel-proxy-selection'
import { openExecutionRouteSocketAsDuplex } from '../tunnels/execution-route-socket-duplex'
import { SystemSshSocksClientSocket } from '../tunnels/system-ssh-socks-client-socket'
import {
  probeSsh2BrowserEgress,
  probeStdioBrowserEgress,
  probeSystemSshBrowserEgress
} from './ssh-browser-egress-probe'
import {
  createSshHostRelayRoute,
  launchSshBrowserNetworkHostRelay,
  type LaunchHostRelay
} from './ssh-browser-network-host-relay'
import {
  finishSshBrowserNetworkRoute,
  isSshBrowserNetworkRouteBaseCurrent,
  type SshBrowserNetworkRouteBase
} from './ssh-browser-network-route-base'
import { toError } from '#shared/errors/to-error'

export type SshBrowserNetworkExecutionRouteDependencies = {
  connectionManager: Pick<SshConnectionManager, 'getConnection'>
  isCurrentAuthority: (authority: DirectSshAuthority) => boolean
  registerAuthorityAbort: (authority: DirectSshAuthority, controller: AbortController) => () => void
  startDynamicForward?: (
    connection: SshConnection,
    signal: AbortSignal
  ) => Promise<SystemSshDynamicForwardProcess>
  readHostProxyEnvironment?: (
    connection: SshConnection,
    signal: AbortSignal,
    login?: SshExecLoginOptions
  ) => Promise<Record<string, string>>
  launchHostRelay?: LaunchHostRelay
}

export async function resolveSshBrowserNetworkExecutionRoute(
  context: BrowserNetworkExecutionRouteContext,
  dependencies: SshBrowserNetworkExecutionRouteDependencies
): Promise<BrowserNetworkExecutionRoute> {
  const host = context.executionHost
  if (host.kind !== 'ssh') {
    throw new Error('browser_tunnel_execution_host_mismatch')
  }
  const authority: DirectSshAuthority = {
    targetId: host.targetId,
    providerEpoch: host.providerEpoch as SshProviderEpoch,
    connectionGeneration: host.connectionGeneration
  }
  const connection = dependencies.connectionManager.getConnection(host.targetId)
  if (
    connection?.getState().status !== 'connected' ||
    !dependencies.isCurrentAuthority(authority)
  ) {
    throw new Error('browser_tunnel_execution_host_unavailable')
  }
  const invalidation = new AbortController()
  const removeAuthorityAbort = dependencies.registerAuthorityAbort(authority, invalidation)
  const abortFromContext = (): void => invalidation.abort()
  context.signal?.addEventListener('abort', abortFromContext, { once: true })
  const releaseInvalidation = (): void => {
    context.signal?.removeEventListener('abort', abortFromContext)
    removeAuthorityAbort()
  }
  if (context.signal?.aborted) {
    releaseInvalidation()
    throw new Error('browser_tunnel_execution_host_stale')
  }
  if (!dependencies.isCurrentAuthority(authority)) {
    releaseInvalidation()
    throw new Error('browser_tunnel_execution_host_stale')
  }
  // A paired lease grants a tunnel, not permission to request credentials
  // from the runtime owner. Include the proxy read and any relay commands.
  const allowPrompts = context.allowSshCredentialPrompts === true
  const options =
    !connection.getClient() && connection.usesSystemSshTransport()
      ? connection.getSystemSshBuildArgsOptions()
      : undefined
  const wait =
    options?.hostKeyPolicy && allowPrompts && context.trackSshCredentialWait
      ? options.createCredentialWait?.()
      : undefined
  let login: SshExecLoginOptions | undefined =
    !allowPrompts && options?.hostKeyPolicy
      ? { nonInteractive: true }
      : wait && { credentialWait: wait }
  try {
    if (wait) {
      context.trackSshCredentialWait?.(wait.elapsedMs)
    }
    const hostProxyEnvironment = await loadHostProxyEnvironment(
      (signal) =>
        (dependencies.readHostProxyEnvironment ?? readSshHostProxyEnvironment)(
          connection,
          signal,
          login
        ),
      invalidation.signal
    )
    if (invalidation.signal.aborted) {
      releaseInvalidation()
      throw new Error('browser_tunnel_execution_host_stale')
    }
    if (!dependencies.isCurrentAuthority(authority)) {
      releaseInvalidation()
      throw new Error('browser_tunnel_execution_host_stale')
    }
    const base: SshBrowserNetworkRouteBase = {
      key: browserNetworkExecutionHostKey(host),
      authority,
      connection,
      invalidation,
      releaseInvalidation,
      connectionManager: dependencies.connectionManager,
      isCurrentAuthority: dependencies.isCurrentAuthority,
      // Destinations leave from the host, so the host's proxy applies, never this machine's Orca setting.
      selectProxy: (target: BrowserNetworkTunnelOpen) =>
        selectBrowserNetworkTunnelProxy(target, null, hostProxyEnvironment())
    }
    const launchHostRelay: LaunchHostRelay = (conn, signal) =>
      (dependencies.launchHostRelay ?? launchSshBrowserNetworkHostRelay)(conn, signal, login)
    const client = connection.getClient()
    if (client) {
      // Once per route, never per connection: hosts that forward normally keep forwarding directly.
      if ((await probeSsh2BrowserEgress(connection)) === 'refused') {
        return (
          (await createSshHostRelayRoute(base, launchHostRelay)) ??
          createSsh2ExecutionRoute(base, client, true)
        )
      }
      return createSsh2ExecutionRoute(base, client, false)
    }
    if (!connection.usesSystemSshTransport()) {
      releaseInvalidation()
      throw new Error('browser_tunnel_execution_host_unavailable')
    }
    if (connection.getSystemSshBuildArgsOptions().hostKeyPolicy) {
      return await createPrivateSshExecutionRoute(base, launchHostRelay, allowPrompts)
    }
    return createSystemSshExecutionRoute(
      base,
      dependencies.startDynamicForward ?? defaultStartDynamicForward,
      launchHostRelay
    )
  } finally {
    if (wait) {
      // A later background proxy retry is outside the original request.
      login = { nonInteractive: true }
      wait.dispose()
    }
  }
}

function createSsh2ExecutionRoute(
  base: SshBrowserNetworkRouteBase,
  client: SshClient,
  forwardingBlocked: boolean
): BrowserNetworkExecutionRoute {
  const isCurrent = (): boolean =>
    isSshBrowserNetworkRouteBaseCurrent(base) && base.connection.getClient() === client
  const forwardOut = (target: BrowserNetworkTunnelOpen): Promise<ClientChannel> =>
    new Promise((resolve, reject) => {
      if (!isCurrent()) {
        reject(new Error('browser_tunnel_execution_host_stale'))
        return
      }
      client.forwardOut('127.0.0.1', 0, target.host, target.port, (error, channel) => {
        if (error) {
          reject(error)
        } else if (!isCurrent()) {
          channel.close()
          reject(new Error('browser_tunnel_execution_host_stale'))
        } else {
          resolve(channel)
        }
      })
    })
  return createChannelRoute(base, forwardOut, isCurrent, forwardingBlocked)
}

/** A newly rerouted host used to open individual ssh2 channels. Retain that
 * boundary: no loopback SOCKS listener and no unauthenticated second login. */
async function createPrivateSshExecutionRoute(
  base: SshBrowserNetworkRouteBase,
  launchHostRelay: LaunchHostRelay,
  allowPrompts: boolean
): Promise<BrowserNetworkExecutionRoute> {
  let login = silentSystemSshForwardBuildArgsOptions(base.connection)
  const target = base.connection.getTarget()
  const isCurrent = () =>
    isSshBrowserNetworkRouteBaseCurrent(base) &&
    base.connection.getSystemSshBuildArgsOptions().hostKeyPolicy === login.hostKeyPolicy
  const open = async (
    options: typeof login,
    destination: BrowserNetworkTunnelOpen,
    signal: AbortSignal,
    timeoutMs?: number,
    wait?: SystemSshCredentialWait
  ) => {
    if (!isCurrent()) {
      throw new Error('browser_tunnel_execution_host_stale')
    }
    const channel = await openSystemSshForwardChannel(
      target,
      destination,
      wait ? { ...options, env: { ...options.env, ...wait.env } } : options,
      signal,
      timeoutMs
    )
    if (!isCurrent() || signal.aborted) {
      channel.close()
      throw new Error('browser_tunnel_execution_host_stale')
    }
    return channel
  }
  const signal = base.invalidation.signal
  const probe = async () => {
    const verdict = await probeStdioBrowserEgress((destination) => open(login, destination, signal))
    if (verdict !== 'mux-refusal' || !login.loginSocket || login.disableControlMaster) {
      return verdict
    }
    // A mux client cannot distinguish a closed port from a policy refusal.
    // Ask once without the socket or prompts. Only a definite policy answer
    // can move traffic off the original, authenticated SSH forwarding path.
    const independent = { ...login, loginSocket: undefined, disableControlMaster: true }
    const direct = await probeStdioBrowserEgress((destination) =>
      open(independent, destination, signal)
    )
    return direct === 'refused' ? direct : verdict
  }
  const verdict = await probe().catch((error: unknown) => {
    base.releaseInvalidation()
    base.invalidation.abort()
    throw error
  })
  if (!isCurrent()) {
    base.releaseInvalidation()
    throw new Error('browser_tunnel_execution_host_stale')
  }
  // Match the ssh2 route. Only an explicit forwarding policy refusal allows
  // switching to a relay that makes destination decisions outside sshd.
  if (verdict === 'refused') {
    const relay = await createSshHostRelayRoute(base, launchHostRelay)
    if (relay) {
      return relay
    }
  }
  // A silent probe can succeed on a master that expires before the next
  // channel. Only the local owner may authorize a later login.
  const interactive = allowPrompts ? systemSshForwardBuildArgsOptions(base.connection) : undefined
  if (
    (interactive && interactive.hostKeyPolicy !== login.hostKeyPolicy) ||
    (verdict === 'login-required' && !interactive?.env?.SSH_ASKPASS)
  ) {
    base.releaseInvalidation()
    base.invalidation.abort()
    throw new Error('browser_tunnel_execution_host_unavailable')
  }
  if (interactive?.env?.SSH_ASKPASS) {
    login = interactive
  }
  const createWait = login.nonInteractive ? undefined : login.createCredentialWait
  return createChannelRoute(
    base,
    (destination, operation, wait) =>
      open(
        login,
        destination,
        AbortSignal.any([signal, operation]),
        wait ? interactiveTimeout : BROWSER_NETWORK_TUNNEL_CONNECT_TIMEOUT_MS,
        wait
      ),
    isCurrent,
    verdict === 'refused',
    createWait
  )
}

const interactiveTimeout = BROWSER_NETWORK_TUNNEL_CONNECT_TIMEOUT_MS + SSH_CREDENTIAL_TIMEOUT_MS

/** Count only time actually spent in the credential UI against the extra
 * allowance. A stalled destination or proxy still has the normal deadline. */
function limitInteractiveConnect(
  socket: BrowserNetworkTunnelSocket,
  wait: SystemSshCredentialWait
): void {
  socket.connectTimeoutMs = interactiveTimeout
  socket.credentialWaitMs = wait.elapsedMs
  const cancelTimeout = startSshOperationTimeout(
    () => socket.destroy(),
    BROWSER_NETWORK_TUNNEL_CONNECT_TIMEOUT_MS,
    wait.elapsedMs
  )
  const stop = (): void => {
    cancelTimeout()
    wait.dispose()
  }
  socket.on('connect', stop)
  socket.on('close', stop)
}

function createChannelRoute(
  base: SshBrowserNetworkRouteBase,
  forwardOut: (
    target: BrowserNetworkTunnelOpen,
    signal: AbortSignal,
    wait?: SystemSshCredentialWait
  ) => Promise<ClientChannel>,
  isValid: () => boolean,
  forwardingBlocked: boolean,
  createWait?: () => SystemSshCredentialWait
): BrowserNetworkExecutionRoute {
  return finishSshBrowserNetworkRoute(base, {
    isValid,
    forwardingBlocked,
    dialer: () => {
      // A rejected proxy never opens a transport or returns a socket. Defer
      // registration until one of those events so it leaves no bridge state.
      let wait: SystemSshCredentialWait | undefined
      const open = (target: BrowserNetworkTunnelOpen, signal: AbortSignal) =>
        forwardOut(target, signal, (wait ??= createWait?.()))
      return {
        onSocket: createWait
          ? (socket) => limitInteractiveConnect(socket, (wait ??= createWait()))
          : undefined,
        connect: (target) => {
          const socket = new BrowserNetworkDeferredSocket()
          const operation = new AbortController()
          socket.once('close', () => operation.abort())
          open(target, operation.signal).then(
            (channel) => socket.attach(channel),
            (error: unknown) => socket.fail(toError(error))
          )
          return socket
        },
        openTransport: open
      }
    }
  })
}

async function createSystemSshExecutionRoute(
  base: SshBrowserNetworkRouteBase,
  startDynamicForward: NonNullable<
    SshBrowserNetworkExecutionRouteDependencies['startDynamicForward']
  >,
  launchHostRelay: LaunchHostRelay
): Promise<BrowserNetworkExecutionRoute> {
  let forward: SystemSshDynamicForwardProcess
  try {
    forward = await startDynamicForward(base.connection, base.invalidation.signal)
  } catch (error) {
    base.releaseInvalidation()
    base.invalidation.abort()
    throw error
  }
  const stopForward = async (): Promise<void> => {
    forward.dispose()
    await forward.close()
  }
  let forwardingBlocked = false
  if ((await probeSystemSshBrowserEgress(forward)) === 'refused') {
    const relay = await createSshHostRelayRoute(base, launchHostRelay).catch(
      async (error: unknown) => {
        await stopForward()
        throw error
      }
    )
    if (relay) {
      await stopForward()
      return relay
    }
    forwardingBlocked = true
  }
  const forwardAlive = (): boolean =>
    forward.process.exitCode === null && forward.process.signalCode === null
  const forwardTo = (target: BrowserNetworkTunnelOpen): SystemSshSocksClientSocket =>
    new SystemSshSocksClientSocket(target, (signal) =>
      openConnectedSocket({ host: '127.0.0.1', port: forward.localPort }, signal)
    )
  const onExit = (): void => base.invalidation.abort()
  const onError = (): void => base.invalidation.abort()
  forward.process.once('exit', onExit)
  forward.process.once('error', onError)
  const closeForward = async (): Promise<void> => {
    forward.process.off('exit', onExit)
    forward.process.off('error', onError)
    await stopForward()
  }
  if (!isSshBrowserNetworkRouteBaseCurrent(base) || !forwardAlive()) {
    await closeForward()
    base.releaseInvalidation()
    throw new Error('browser_tunnel_execution_host_stale')
  }
  return finishSshBrowserNetworkRoute(base, {
    isValid: forwardAlive,
    forwardingBlocked,
    close: closeForward,
    dialer: {
      connect: forwardTo,
      openTransport: (endpoint, signal) => {
        const socket = forwardTo(endpoint)
        signal.addEventListener('abort', () => socket.destroy(), { once: true })
        return openExecutionRouteSocketAsDuplex(socket)
      }
    }
  })
}

function defaultStartDynamicForward(
  connection: SshConnection,
  signal: AbortSignal
): Promise<SystemSshDynamicForwardProcess> {
  return startSystemSshDynamicForwardProcess(
    connection.getTarget(),
    // The egress probe reads the host's answer from stderr, which a quiet LogLevel would hide.
    { ...connection.getSystemSshBuildArgsOptions(), logChannelFailures: true },
    signal
  )
}
