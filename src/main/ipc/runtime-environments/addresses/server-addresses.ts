import { isDeepStrictEqual } from 'node:util'
import {
  listEnvironments,
  resolveEnvironment
} from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { findEnvironmentWithHostKey } from '../../../../shared/remote-runtime/host-catalog/runtime-environment-host-key-match'
import {
  canHaveMoreAddresses,
  getPreferredPairedRuntimeConnection,
  type KnownRuntimeEnvironment
} from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import {
  PAIRED_ADDRESS_ID,
  RUNTIME_ENVIRONMENT_ADDRESSES_CHANGED_CHANNEL,
  serverAddressHost,
  type RuntimeEnvironmentAddressChange,
  type RuntimeEnvironmentAddressChangeResult,
  type RuntimeEnvironmentAddresses
} from '../../../../shared/remote-runtime/host-catalog/runtime-environment-addresses'
import type { PairedRuntimeConnection } from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { setDialEndpointResolver } from '../../../../shared/remote-runtime/pairing/remote-runtime-dial-endpoint'
import { probeAllRemoteRuntimeSocketsNow } from '../../../../shared/remote-runtime/remote-runtime-socket-liveness'
import { getRuntimeDesktopSurface } from '../../../runtime/construction/runtime-desktop-surface'
import { sharedControlConnections } from '../connections/runtime-environment-connection-caches'
import {
  getOwnedRuntimeEnvironmentStatusOwner,
  getRuntimeEnvironmentStatusSnapshot
} from '../connections/runtime-environment-request-connections'
import { onRuntimeEnvironmentStatusPublished } from '../status/runtime-environment-status-owner'
import { addressesAfterPairing, changedServerAddresses } from './server-address-changes'
import { ServerAddressPolicy } from './server-address-policy'
import { probeServerAddress, type ServerStatusAnswer } from './server-address-probe'
import {
  onlyPairedAddress,
  readServerAddresses,
  saveServerAddresses,
  type SavedServerAddresses
} from './server-address-store'
import { serverLink } from './server-link'

type ManagedServer = {
  connection: PairedRuntimeConnection
  saved: SavedServerAddresses
  /** Only while there is a choice to make; a server with one address behaves as before. */
  policy: ServerAddressPolicy<ServerStatusAnswer> | null
}

const servers = new Map<string, ManagedServer>()
/** Host key and paired address → the address in use, for servers not on their paired one. */
const routes = new Map<string, string>()
let userDataPath: string | null = null
let reopenTerminalStreams: (environmentId: string) => void = () => {}
let stopStatus: (() => void) | null = null
let work: Promise<unknown> = Promise.resolve()

const routeKey = (connection: PairedRuntimeConnection): string =>
  `${connection.hostPublicKeyB64}\n${connection.endpoint}`

/** Reads and changes run one at a time, so a slow check can't save over a newer list. */
function inOrder<T>(task: () => Promise<T>): Promise<T> {
  const next = work.then(task, task)
  work = next.catch(() => undefined)
  return next
}

export async function startServerAddresses(args: {
  userDataPath: string
  reopenTerminalStreams: (environmentId: string) => void
}): Promise<void> {
  stopStatus?.()
  for (const { policy } of servers.values()) {
    policy?.stop()
  }
  servers.clear()
  routes.clear()
  userDataPath = args.userDataPath
  reopenTerminalStreams = args.reopenTerminalStreams
  setDialEndpointResolver((connection) => routes.get(routeKey(connection)) ?? null)
  stopStatus = onRuntimeEnvironmentStatusPublished((snapshot) =>
    servers.get(snapshot.environmentId)?.policy?.linkChanged(serverLink(snapshot))
  )
  await reloadServerAddresses()
}

/** The saved servers changed: follow re-pairings and drop removed ones. Never fails its caller. */
export function reloadServerAddresses(): Promise<void> {
  return inOrder(async () => {
    const root = requireUserDataPath()
    const saved = await readServerAddresses(root)
    const environments = new Map((await listEnvironments(root)).map((entry) => [entry.id, entry]))
    for (const environmentId of servers.keys()) {
      if (!environments.has(environmentId)) {
        dropServer(environmentId)
      }
    }
    for (const [environmentId, entry] of saved) {
      const environment = environments.get(environmentId)
      if (environment) {
        applyServer(environment, entry)
      }
    }
  }).catch((error: unknown) => {
    console.warn('[runtime-environments] reading server addresses failed:', error)
  })
}

/** The network came back: look for a better address now instead of at the next check. */
export function recheckServerAddresses(): void {
  for (const { policy } of servers.values()) {
    policy?.checkNow()
  }
}

/** Null for a server whose address Orca or SSH manages. */
export async function getServerAddresses(
  selector: string
): Promise<RuntimeEnvironmentAddresses | null> {
  const environment = await resolveEnvironment(requireUserDataPath(), selector)
  return canHaveMoreAddresses(environment) ? describe(environment.id, manage(environment)) : null
}

export function changeServerAddresses(
  selector: string,
  change: RuntimeEnvironmentAddressChange
): Promise<RuntimeEnvironmentAddressChangeResult> {
  return inOrder(async () => {
    const root = requireUserDataPath()
    const environment = await resolveEnvironment(root, selector)
    if (!canHaveMoreAddresses(environment)) {
      return { ok: false, reason: 'invalid' }
    }
    const next = await changedServerAddresses(
      getPreferredPairedRuntimeConnection(environment),
      manage(environment).saved,
      change
    )
    if (typeof next === 'string') {
      return { ok: false, reason: next }
    }
    await saveServerAddresses(root, environment.id, next)
    return { ok: true, addresses: describe(environment.id, applyServer(environment, next)) }
  })
}

/** Runs a pairing that may be of a saved server, which then keeps the other addresses it had. */
export function pairKeepingAddresses<T extends { environment: KnownRuntimeEnvironment }>(
  root: string,
  hostPublicKeyB64: string,
  pair: () => Promise<T>
): Promise<T> {
  return inOrder(async () => {
    const before = findEnvironmentWithHostKey(await listEnvironments(root), hostPublicKeyB64)
    const outcome = await pair()
    const { environment } = outcome
    if (before && canHaveMoreAddresses(before) && canHaveMoreAddresses(environment)) {
      try {
        const { endpoint, hostPublicKeyB64: key } = getPreferredPairedRuntimeConnection(environment)
        const saved = (await readServerAddresses(root)).get(environment.id)
        const next = addressesAfterPairing(
          saved?.hostPublicKeyB64 === key ? saved : onlyPairedAddress(environment),
          getPreferredPairedRuntimeConnection(before).endpoint,
          endpoint
        )
        await saveServerAddresses(root, environment.id, next)
        // Starts over from the best address: this pairing replaces every connection anyway.
        dropServer(environment.id)
        applyServer(environment, next)
      } catch (error) {
        console.warn('[runtime-environments] keeping the server’s other addresses failed:', error)
      }
    }
    return outcome
  })
}

function manage(environment: KnownRuntimeEnvironment): ManagedServer {
  return servers.get(environment.id) ?? applyServer(environment, onlyPairedAddress(environment))
}

function applyServer(
  environment: KnownRuntimeEnvironment,
  saved: SavedServerAddresses
): ManagedServer {
  const environmentId = environment.id
  const connection = getPreferredPairedRuntimeConnection(environment)
  const previous = servers.get(environmentId)
  if (
    !canHaveMoreAddresses(environment) ||
    connection.hostPublicKeyB64 !== saved.hostPublicKeyB64
  ) {
    dropServer(environmentId)
    return { connection, saved, policy: null }
  }
  const samePlace = previous && routeKey(previous.connection) === routeKey(connection)
  // Ordinary use rewrites the server records often; that must not restart the checks.
  if (samePlace && isDeepStrictEqual(previous.saved, saved)) {
    previous.connection = connection
    return previous
  }
  if (previous && !samePlace) {
    routes.delete(routeKey(previous.connection))
  }
  const server: ManagedServer = { connection, saved, policy: previous?.policy ?? null }
  servers.set(environmentId, server)
  const order = saved.addresses.map(({ id }) => id)
  if (server.policy) {
    setRoute(server, server.policy.activeId)
    server.policy.configure(order, saved.pinnedId)
  } else if (order.length > 1) {
    server.policy = new ServerAddressPolicy(order, saved.pinnedId, {
      probe: (addressId, signal) => probeSaved(environmentId, addressId, signal),
      moveTo: (addressId, answer, lost) => moveServer(environmentId, addressId, answer, lost)
    })
    setRoute(server, server.policy.activeId)
    const snapshot = getRuntimeEnvironmentStatusSnapshot(environmentId)
    if (snapshot) {
      server.policy.linkChanged(serverLink(snapshot))
    }
  }
  publish(environmentId, server)
  return server
}

function dropServer(environmentId: string): void {
  const server = servers.get(environmentId)
  if (server) {
    server.policy?.stop()
    routes.delete(routeKey(server.connection))
    servers.delete(environmentId)
  }
}

function endpointOf(server: ManagedServer, addressId: string): string | null {
  const address = server.saved.addresses.find(({ id }) => id === addressId)
  return address ? (address.endpoint ?? server.connection.endpoint) : null
}

/** True when the server is dialed somewhere else than before. */
function setRoute(server: ManagedServer, addressId: string): boolean {
  const key = routeKey(server.connection)
  const endpoint = endpointOf(server, addressId)
  if (!endpoint || endpoint === server.connection.endpoint) {
    return routes.delete(key)
  }
  const moved = routes.get(key) !== endpoint
  routes.set(key, endpoint)
  return moved
}

async function probeSaved(
  environmentId: string,
  addressId: string,
  signal: AbortSignal
): Promise<ServerStatusAnswer | null> {
  const server = servers.get(environmentId)
  const endpoint = server && endpointOf(server, addressId)
  if (!server || !endpoint) {
    return null
  }
  try {
    // Read again: pairing swaps the access token once more after the server is saved.
    const environment = await resolveEnvironment(requireUserDataPath(), environmentId)
    const connection = getPreferredPairedRuntimeConnection(environment)
    return await probeServerAddress(connection, endpoint, signal)
  } catch {
    return null
  }
}

function moveServer(
  environmentId: string,
  addressId: string,
  answer: ServerStatusAnswer | null,
  lost: boolean
): boolean {
  const server = servers.get(environmentId)
  if (!server) {
    return true
  }
  const control = sharedControlConnections.get(environmentId)?.connection
  const ready = control?.isReady() ?? false
  if (!lost && ready && control && control.getDiagnostics().pendingRequestCount > 0) {
    return false
  }
  const moved = setRoute(server, addressId)
  if (ready) {
    control?.reconnectNow({ replaceReady: true })
  } else if (answer) {
    // Replaces a check still waiting on the old address, then connects the control socket.
    getOwnedRuntimeEnvironmentStatusOwner(environmentId)?.acceptVerified(answer)
    probeAllRemoteRuntimeSocketsNow()
  } else {
    control?.reconnectNow()
  }
  if (moved) {
    // Terminals have sockets of their own, still open or dying on the old address.
    reopenTerminalStreams(environmentId)
  }
  publish(environmentId, server)
  return true
}

function describe(environmentId: string, server: ManagedServer): RuntimeEnvironmentAddresses {
  return {
    environmentId,
    addresses: server.saved.addresses.map(({ id, endpoint }) => ({
      id,
      host: serverAddressHost(endpoint ?? server.connection.endpoint)
    })),
    pinnedId: server.saved.pinnedId,
    activeId: server.policy?.activeId ?? PAIRED_ADDRESS_ID
  }
}

function publish(environmentId: string, server: ManagedServer): void {
  getRuntimeDesktopSurface().sendToRenderers?.(
    RUNTIME_ENVIRONMENT_ADDRESSES_CHANGED_CHANNEL,
    describe(environmentId, server)
  )
}

function requireUserDataPath(): string {
  if (userDataPath === null) {
    throw new Error('Server addresses are not loaded yet.')
  }
  return userDataPath
}
