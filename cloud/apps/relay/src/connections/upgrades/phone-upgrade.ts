import {
  decodeEarlyE2eeHeader,
  decodeRelayPhoneAuthHeader,
  MAX_EARLY_E2EE_HEADER_BYTES,
  RELAY_PHONE_AUTH_HEADER,
  RELAY_PHONE_E2EE_HELLO_HEADER
} from '@orca-cloud/relay-contract/control-messages'
import { RELAY_CLOSE_CODE } from '@orca-cloud/relay-contract/close-codes'
import { RelayAuthSchema } from '@orca-cloud/relay-contract/credential-messages'
import type { RawData, WebSocketServer } from 'ws'
import type WebSocket from 'ws'
import type { RelayAssignmentStore } from '../../assignment/assignment-store.js'
import type { RelayConfig } from '../../config.js'
import type { RelayCredentialStore } from '../../credentials/credential-store.js'
import type { EdgeAssignments } from '../../edge-relay.js'
import type { RelayObservability } from '../../observability/relay-observability.js'
import type { HostSessionRegistry } from '../host-session-registry.js'
import type {
  PendingHostDataReservation,
  RelayConnectionLedger
} from '../relay-connection-ledger.js'
import { closeRelayWebSocket } from '../relay-websocket-close.js'
import type { UpgradeAdmission } from './upgrade-admission.js'
import {
  decodePathSegment,
  firstHeader,
  rejectUpgrade,
  type UpgradeRequest
} from './upgrade-request.js'
import { awaitFirstFrame, closeUnavailable, firstPayload, openUpgrade } from './upgraded-socket.js'

export type PhoneUpgradeDependencies = {
  config: RelayConfig
  store: RelayCredentialStore
  assignments: RelayAssignmentStore
  edgeAssignments: EdgeAssignments | undefined
  sessions: HostSessionRegistry
  connectionLedger: RelayConnectionLedger | null
  admission: UpgradeAdmission
  observability: RelayObservability
}

type LeadingFrameFilter = (data: RawData, binary: boolean) => boolean

type PhoneConnection = {
  webSocket: WebSocket
  hostId: string
  hostData: PendingHostDataReservation | undefined
}

export function handlePhoneUpgrade(
  dependencies: PhoneUpgradeDependencies,
  server: WebSocketServer,
  upgrade: UpgradeRequest,
  hostSegment: string
): void {
  const { connectionLedger, admission } = dependencies
  const { request, socket, source } = upgrade
  const hostId = decodePathSegment(hostSegment)
  if (hostId === null || !/^[A-Za-z0-9_-]{16}$/.test(hostId)) {
    rejectUpgrade(socket, 429, 'Too Many Requests')
    return
  }
  const reserved = connectionLedger?.tryReservePhone() ?? null
  if (connectionLedger && !reserved) {
    rejectUpgrade(socket, 503, 'Service Unavailable')
    return
  }
  if (!admission.admit(source)) {
    reserved?.upgrade.release()
    reserved?.hostData.release()
    rejectUpgrade(socket, 429, 'Too Many Requests')
    return
  }
  const release = (): void => {
    admission.settle(source)
    reserved?.upgrade.release()
    reserved?.hostData.release()
  }
  socket.once('close', release)
  const authHeader = firstHeader(request.headers[RELAY_PHONE_AUTH_HEADER])
  const helloHeader = firstHeader(request.headers[RELAY_PHONE_E2EE_HELLO_HEADER])
  openUpgrade(
    server,
    upgrade,
    { kind: 'client', admission, connection: reserved?.upgrade ?? null, release },
    (webSocket) => {
      if (reserved) {
        webSocket.once('close', () => reserved.hostData.release())
      }
      const phone = { webSocket, hostId, hostData: reserved?.hostData }
      if (authHeader === undefined) {
        awaitFirstFrame(dependencies, webSocket, source, async (raw) => {
          await connectPhone(
            dependencies,
            phone,
            RelayAuthSchema.safeParse(firstPayload(raw, 'relay-auth'))
          )
        })
        return
      }
      admission.settle(source)
      const consumeLeadingClientFrame = watchRedundantAuth(webSocket)
      const e2eeHello = decodeEarlyE2eeHeader(helloHeader, MAX_EARLY_E2EE_HEADER_BYTES) ?? undefined
      const auth = RelayAuthSchema.safeParse({
        v: 1,
        mode: 'connect',
        credential: decodeRelayPhoneAuthHeader(authHeader) ?? ''
      })
      void connectPhone(dependencies, phone, auth, { e2eeHello, consumeLeadingClientFrame }).catch(
        (error: unknown) => closeUnavailable(webSocket, 'early phone auth failed', error)
      )
    }
  )
}

// Redundant relay-auth can only arrive as the first frame while auth is in flight.
function watchRedundantAuth(webSocket: WebSocket): () => LeadingFrameFilter | undefined {
  let pending = true
  const onMessage = (): void => {
    pending = false
    webSocket.off('message', onMessage)
  }
  webSocket.on('message', onMessage)
  webSocket.once('close', () => webSocket.off('message', onMessage))
  return () => {
    webSocket.off('message', onMessage)
    if (!pending) {
      return undefined
    }
    pending = false
    return (data, binary) => !binary && data.toString().startsWith('{"type":"relay-auth"')
  }
}

async function connectPhone(
  dependencies: PhoneUpgradeDependencies,
  phone: PhoneConnection,
  auth: ReturnType<typeof RelayAuthSchema.safeParse>,
  early?: {
    e2eeHello?: string
    consumeLeadingClientFrame?: () => LeadingFrameFilter | undefined
  }
): Promise<void> {
  if (!auth.success) {
    refusePhone(dependencies, phone, 'invalid relay auth')
    return
  }
  const { credential } = auth.data
  if (dependencies.config.role === 'director') {
    await movePhoneToCell(dependencies, phone, credential)
    return
  }
  await dependencies.sessions.acceptClient(
    phone.webSocket,
    phone.hostId,
    credential,
    phone.hostData,
    early
  )
}

async function movePhoneToCell(
  dependencies: PhoneUpgradeDependencies,
  phone: PhoneConnection,
  credential: string
): Promise<void> {
  const { store, assignments, edgeAssignments, observability } = dependencies
  const { webSocket, hostId, hostData } = phone
  const invite = await store.resolveInviteForMove(hostId, credential)
  const identity = invite ? { userId: invite.userId, relayHostId: hostId } : null
  // Released combined-service invites gain their first durable cell assignment here.
  // A host on the relay edge is answered there; the liveness rule would re-place it.
  const assignment = identity
    ? ((await edgeAssignments?.edgeAssignment(identity)) ??
      (await assignments.resolve(identity)) ??
      (await assignments.assign(identity)))
    : null
  if (!assignment) {
    refusePhone(dependencies, phone, 'invalid invite')
    return
  }
  hostData?.release()
  observability.recordAuth(true)
  webSocket.send(
    JSON.stringify({
      type: 'relay-moved',
      v: 1,
      cellUrl: assignment.cellUrl,
      assignmentEpoch: assignment.assignmentEpoch
    })
  )
  closeRelayWebSocket(webSocket, RELAY_CLOSE_CODE.DRAINING, 'connect to assigned cell')
}

function refusePhone(
  { observability }: PhoneUpgradeDependencies,
  { webSocket, hostData }: PhoneConnection,
  reason: string
): void {
  hostData?.release()
  observability.recordAuth(false)
  webSocket.send(
    JSON.stringify({ type: 'relay-hello', ok: false, code: RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL })
  )
  closeRelayWebSocket(webSocket, RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL, reason)
}
