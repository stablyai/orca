import { RELAY_ADMISSION_BUDGETS } from '@orca-cloud/relay-contract/admission-budgets'
import {
  parseRelayHostCapabilities,
  RELAY_ASSIGNMENT_LEASE_HEADER,
  RELAY_HOST_CAPABILITIES_HEADER
} from '@orca-cloud/relay-contract/control-messages'
import type { WebSocketServer } from 'ws'
import { readBearer, type RelayTokenClaims } from '../../authentication/relay-token-verifier.js'
import type { CellReserveBook } from '../../cell/reservations/cell-reserve-book.js'
import type { RelayObservability } from '../../observability/relay-observability.js'
import type { HostSessionRegistry } from '../host-session-registry.js'
import type { RelayConnectionLedger } from '../relay-connection-ledger.js'
import type { UpgradeAdmission } from './upgrade-admission.js'
import { firstHeader, rejectUpgrade, type UpgradeRequest } from './upgrade-request.js'
import { openUpgrade } from './upgraded-socket.js'

const HOST_HELLO_SHED_RETRY_AFTER_SECONDS = 2
// Shipped desktops ignore it; it is for the ones that learn to read it.
const CELL_FULL_RETRY_AFTER_SECONDS = 2

export type HostControlUpgradeDependencies = {
  verifyRelayToken: (token: string) => Promise<RelayTokenClaims | null>
  databaseShedding: () => boolean
  reserveBook: CellReserveBook | undefined
  sessions: HostSessionRegistry
  connectionLedger: RelayConnectionLedger | null
  admission: UpgradeAdmission
  observability: RelayObservability
}

export function handleHostControlUpgrade(
  dependencies: HostControlUpgradeDependencies,
  server: WebSocketServer,
  upgrade: UpgradeRequest
): void {
  const { verifyRelayToken, observability } = dependencies
  const { request, socket } = upgrade
  const bearer = readBearer(request.headers.authorization)
  if (!bearer) {
    observability.recordAuth(false)
    rejectUpgrade(socket, 401, 'Unauthorized')
    return
  }
  void verifyRelayToken(bearer)
    .then((identity) => {
      if (socket.destroyed) {
        return
      }
      if (!identity) {
        observability.recordAuth(false)
        rejectUpgrade(socket, 401, 'Unauthorized')
        return
      }
      admitHostControl(dependencies, server, upgrade, identity)
    })
    .catch((error: unknown) => {
      // A throw in the upgrade handling above must cost this socket, not the process.
      console.warn(
        `[orca-relay] control upgrade failed: ${error instanceof Error ? error.message : 'unknown'}`
      )
      socket.destroy()
    })
}

function admitHostControl(
  dependencies: HostControlUpgradeDependencies,
  server: WebSocketServer,
  upgrade: UpgradeRequest,
  identity: RelayTokenClaims
): void {
  const { databaseShedding, reserveBook, sessions, connectionLedger, admission, observability } =
    dependencies
  const { request, socket } = upgrade
  const host = { userId: identity.sub, relayHostId: identity.relayHostId }
  const isRebind = sessions.hasActiveControl(host)
  const reserveAdmission = sessions.reserveAdmissionFor(host)
  // Shed before several 2s pool waits; shipped desktops use ordinary connect-error backoff and ignore Retry-After.
  // Preserve live-control rebinds: they rotate leases rather than reconnect.
  if (!isRebind && reserveAdmission === null && databaseShedding()) {
    observability.recordHostHelloShed()
    rejectUpgrade(socket, 503, 'Service Unavailable', HOST_HELLO_SHED_RETRY_AFTER_SECONDS)
    return
  }
  // Booked upgrades can reach hard cap; return booking unit only after upgrade reserves its own, counting host once.
  const connection =
    connectionLedger?.tryReserveControl(isRebind || reserveAdmission === 'booked') ?? null
  if (connection && reserveAdmission === 'booked') {
    reserveBook?.handOff(host.userId, host.relayHostId)
  }
  if (connectionLedger && !connection) {
    rejectUpgrade(
      socket,
      503,
      'Service Unavailable',
      sessions.inReserveMode() ? CELL_FULL_RETRY_AFTER_SECONDS : undefined
    )
    return
  }
  if (
    !connectionLedger &&
    admission.totalConnections >= RELAY_ADMISSION_BUDGETS.cloudRunConcurrency
  ) {
    rejectUpgrade(socket, 429, 'Too Many Requests')
    return
  }
  // Register release before other work can throw; outer-catch socket destruction must return the connection unit.
  const release = (): void => connection?.release()
  socket.once('close', release)
  observability.recordAuth(true)
  openUpgrade(server, upgrade, { kind: 'control', admission, connection, release }, (webSocket) => {
    sessions.acceptControl(
      webSocket,
      identity,
      connection?.inclusionWatermark,
      parseRelayHostCapabilities(request.headers[RELAY_HOST_CAPABILITIES_HEADER]),
      firstHeader(request.headers[RELAY_ASSIGNMENT_LEASE_HEADER])
    )
  })
}
