import { isDeepStrictEqual } from 'node:util'
import {
  listEnvironments,
  resolveEnvironment
} from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import {
  findEnvironmentWithHostKey,
  sameHostKeyB64
} from '../../../../shared/remote-runtime/host-catalog/runtime-environment-host-key-match'
import {
  canHaveMoreAddresses,
  getPreferredPairedRuntimeConnection,
  type KnownRuntimeEnvironment
} from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import {
  PAIRED_ADDRESS_ID,
  RUNTIME_ENVIRONMENT_ADDRESSES_CHANGED_CHANNEL,
  type RuntimeEnvironmentAddressChange,
  type RuntimeEnvironmentAddressChangeResult,
  type RuntimeEnvironmentAddresses
} from '../../../../shared/remote-runtime/host-catalog/runtime-environment-addresses'
import type { PairedRuntimeConnection } from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { setDialEndpointResolver } from '../../../../shared/remote-runtime/pairing/remote-runtime-dial-endpoint'
import { getRuntimeDesktopSurface } from '../../../runtime/construction/runtime-desktop-surface'
import { getRuntimeEnvironmentStatusSnapshot } from '../connections/runtime-environment-request-connections'
import { onRuntimeEnvironmentStatusPublished } from '../status/runtime-environment-status-owner'
import {
  changedServerAddresses,
  currentAddresses,
  newAddressFailure,
  readCurrentAddresses
} from './server-address-changes'
import { ServerAddressPolicy } from './server-address-policy'
import { probeSavedServer, type ServerStatusAnswer } from './server-address-probe'
import { inOrder } from './server-address-queue'
import {
  readServerAddresses,
  saveServerAddresses,
  writeServerAddresses,
  type SavedServerAddresses
} from './server-address-store'
import { hasWorkingLink, redialServer, serverIsBusy, serverLinkAnswers } from './server-connections'
import { serverLink } from './server-link'
import {
  clearRoute,
  endpointOf,
  listedAddresses,
  routedEndpoint,
  routeKey,
  setRoute,
  type RoutedServer
} from './server-routes'

/** Closes streams that have sockets of their own; their windows open them again. */
type ReopenStreams = (environmentId: string, which: 'terminals' | 'all') => void

type ManagedServer = RoutedServer & {
  /** Null until there is a choice to make; a server with one address behaves as before. */
  policy: ServerAddressPolicy<ServerStatusAnswer> | null
}

const servers = new Map<string, ManagedServer>()
let userDataPath: string | null = null
let reopenStreams: ReopenStreams = () => {}
let stopStatus: (() => void) | null = null
const started = Promise.withResolvers<void>()

/** Starting again, as a window opening on a headless server does, keeps the addresses in use. */
export async function startServerAddresses(args: {
  userDataPath: string
  reopenStreams: ReopenStreams
}): Promise<void> {
  reopenStreams = args.reopenStreams
  if (userDataPath !== args.userDataPath) {
    stopStatus?.()
    for (const environmentId of servers.keys()) {
      dropServer(environmentId)
    }
    userDataPath = args.userDataPath
    setDialEndpointResolver(routedEndpoint)
    stopStatus = onRuntimeEnvironmentStatusPublished((snapshot) =>
      servers.get(snapshot.environmentId)?.policy?.linkChanged(serverLink(snapshot))
    )
  }
  await reloadServerAddresses()
  started.resolve()
}

/** The saved servers changed: follow re-pairings and drop removed ones. Never fails its caller. */
export function reloadServerAddresses(): Promise<void> {
  return inOrder(async () => {
    const root = requireUserDataPath()
    const saved = await readServerAddresses(root)
    const environments = new Map((await listEnvironments(root)).map((entry) => [entry.id, entry]))
    let outdated = [...saved.keys()].some((environmentId) => !environments.has(environmentId))
    for (const environmentId of new Set([...servers.keys(), ...saved.keys()])) {
      const environment = environments.get(environmentId)
      if (!environment || !canHaveMoreAddresses(environment)) {
        dropServer(environmentId)
        continue
      }
      const entry = saved.get(environmentId)
      const next = currentAddresses(environment, entry)
      if (entry && next !== entry) {
        saved.set(environmentId, next)
        outdated = true
      }
      applyServer(environment, next)
    }
    if (outdated) {
      await writeServerAddresses(root, saved)
    }
  }).catch((error: unknown) => {
    console.warn('[runtime-environments] reading server addresses failed:', error)
  })
}

/** The network came back or changed: check the addresses now instead of at the next check. */
export function recheckServerAddresses(): void {
  for (const { policy } of servers.values()) {
    policy?.networkChanged()
  }
}

/** Null for a server whose address Orca or SSH manages. */
export async function getServerAddresses(
  selector: string
): Promise<RuntimeEnvironmentAddresses | null> {
  // Settings can open while Orca is still starting.
  await started.promise
  const environment = await resolveEnvironment(requireUserDataPath(), selector)
  return canHaveMoreAddresses(environment)
    ? describe(environment.id, await manage(environment))
    : null
}

export async function changeServerAddresses(
  selector: string,
  change: RuntimeEnvironmentAddressChange
): Promise<RuntimeEnvironmentAddressChangeResult> {
  const root = requireUserDataPath()
  let answered: PairedRuntimeConnection | null = null
  if (change.kind === 'add') {
    // Before its turn: this can take seconds, which pairing and reloads would have to wait out.
    const environment = await resolveEnvironment(root, selector)
    answered = getPreferredPairedRuntimeConnection(environment)
    const failure = canHaveMoreAddresses(environment)
      ? await newAddressFailure(answered, (await manage(environment)).saved, change.address)
      : 'invalid'
    if (failure) {
      return { ok: false, reason: failure }
    }
  }
  return inOrder(async () => {
    const environment = await resolveEnvironment(root, selector)
    if (!canHaveMoreAddresses(environment)) {
      return { ok: false, reason: 'invalid' }
    }
    const connection = getPreferredPairedRuntimeConnection(environment)
    if (answered && !sameHostKeyB64(answered.hostPublicKeyB64, connection.hostPublicKeyB64)) {
      return { ok: false, reason: 'different-server' }
    }
    const next = changedServerAddresses(connection, (await manage(environment)).saved, change)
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
    let had: SavedServerAddresses | null = null
    if (before && canHaveMoreAddresses(before)) {
      try {
        had = await readCurrentAddresses(root, before)
        // First, so a reload can finish the list if Orca stops before it is saved below.
        await saveServerAddresses(root, before.id, had)
      } catch (error) {
        warnNotKept(error)
      }
    }
    const outcome = await pair()
    const { environment } = outcome
    if (had && canHaveMoreAddresses(environment)) {
      try {
        const next = currentAddresses(environment, had)
        await saveServerAddresses(root, environment.id, next)
        dropServer(environment.id)
        applyServer(environment, next, true)
      } catch (error) {
        warnNotKept(error)
      }
    }
    return outcome
  })
}

function warnNotKept(error: unknown): void {
  console.warn('[runtime-environments] keeping the server’s other addresses failed:', error)
}

/** Reads a server not loaded yet: its list may have been unreadable when Orca started. */
async function manage(environment: KnownRuntimeEnvironment): Promise<ManagedServer> {
  const known = servers.get(environment.id)
  const saved = known?.saved ?? (await readCurrentAddresses(requireUserDataPath(), environment))
  return servers.get(environment.id) ?? applyServer(environment, saved)
}

function applyServer(
  environment: KnownRuntimeEnvironment,
  saved: SavedServerAddresses,
  /** Starts at the best address: a pairing replaces every connection anyway. */
  startOver = false
): ManagedServer {
  const environmentId = environment.id
  const connection = getPreferredPairedRuntimeConnection(environment)
  const previous = servers.get(environmentId)
  if (
    !canHaveMoreAddresses(environment) ||
    !sameHostKeyB64(connection.hostPublicKeyB64, saved.hostPublicKeyB64)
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
    clearRoute(previous.connection)
  }
  const server: ManagedServer = { connection, saved, policy: previous?.policy ?? null }
  servers.set(environmentId, server)
  const order = saved.addresses.map(({ id }) => id)
  if (server.policy) {
    // An address just removed stays in use until the policy has moved the connections off it.
    if (endpointOf(server, server.policy.activeId)) {
      setRoute(server, server.policy.activeId)
    }
    server.policy.configure(order, saved.pinnedId)
  } else if (order.length > 1) {
    const snapshot = getRuntimeEnvironmentStatusSnapshot(environmentId)
    const link = snapshot ? serverLink(snapshot) : 'off'
    server.policy = new ServerAddressPolicy(
      order,
      saved.pinnedId,
      {
        probe: (addressId, signal) => probeSaved(environmentId, addressId, signal),
        linkAnswers: (signal) => serverLinkAnswers(environmentId, signal),
        moveTo: (addressId, answer, lost) => moveServer(environmentId, addressId, answer, lost)
      },
      // Its connections were opened with no choice to make.
      link === 'up' && !startOver ? PAIRED_ADDRESS_ID : undefined
    )
    setRoute(server, server.policy.activeId)
    server.policy.linkChanged(link)
    server.policy.configure(order, saved.pinnedId)
  }
  publish(environmentId, server)
  return server
}

function dropServer(environmentId: string): void {
  const server = servers.get(environmentId)
  if (server) {
    server.policy?.stop()
    clearRoute(server.connection)
    servers.delete(environmentId)
  }
}

async function probeSaved(
  environmentId: string,
  addressId: string,
  signal: AbortSignal
): Promise<ServerStatusAnswer | null> {
  const server = servers.get(environmentId)
  const endpoint = server && endpointOf(server, addressId)
  return endpoint ? probeSavedServer(requireUserDataPath(), environmentId, endpoint, signal) : null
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
  if (!lost && serverIsBusy(environmentId)) {
    return false
  }
  const working = !lost && hasWorkingLink(environmentId)
  const moved = setRoute(server, addressId)
  redialServer(environmentId, { answer, moved, working, lost })
  if (moved) {
    // On a working address the others can finish, and some miss events while they reopen. A pin or
    // removal comes without an answer, and rules the old address out.
    reopenStreams(environmentId, working && answer ? 'terminals' : 'all')
  }
  publish(environmentId, server)
  return true
}

function describe(environmentId: string, server: ManagedServer): RuntimeEnvironmentAddresses {
  const activeId = server.policy?.activeId ?? PAIRED_ADDRESS_ID
  return { environmentId, ...listedAddresses(server), activeId }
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
