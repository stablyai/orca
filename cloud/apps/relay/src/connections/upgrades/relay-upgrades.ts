import type { ServerType } from '@hono/node-server'
import { RELAY_PROTOCOL_LIMITS } from '@orca-cloud/relay-contract/protocol-limits'
import { WebSocketServer } from 'ws'
import {
  handleHostControlUpgrade,
  type HostControlUpgradeDependencies
} from './host-control-upgrade.js'
import { handleHostDataUpgrade, hostDataResponseHeaders } from './host-data-upgrade.js'
import { handlePhoneUpgrade, type PhoneUpgradeDependencies } from './phone-upgrade.js'
import { admissionSource, rejectUpgrade } from './upgrade-request.js'

const PHONE_PATH = '/v1/connect/'
const HOST_DATA_PATH = '/v1/host/data/'
const HOST_CONTROL_PATH = '/v1/host/control'

function webSocketServer(maxPayload: number): WebSocketServer {
  return new WebSocketServer({
    noServer: true,
    clientTracking: false,
    perMessageDeflate: false,
    maxPayload
  })
}

export function attachRelayUpgrades(
  server: ServerType,
  dependencies: PhoneUpgradeDependencies & HostControlUpgradeDependencies
): { close: () => void } {
  const { config } = dependencies
  const controls = webSocketServer(1024 * 1024)
  const clients = webSocketServer(RELAY_PROTOCOL_LIMITS.maxFrameBytes)
  const dataSockets = webSocketServer(RELAY_PROTOCOL_LIMITS.maxFrameBytes)
  const dataResponseHeaders = hostDataResponseHeaders(dataSockets)

  server.on('upgrade', (request, socket, head) => {
    const { pathname, search } = new URL(request.url ?? '/', config.publicUrl)
    const upgrade = { request, socket, head, source: admissionSource(request) }
    if (search) {
      rejectUpgrade(socket, 400, 'Bad Request')
      return
    }
    if (pathname.startsWith(PHONE_PATH)) {
      handlePhoneUpgrade(dependencies, clients, upgrade, pathname.slice(PHONE_PATH.length))
      return
    }
    // Hosts connect only to cells.
    if (config.role !== 'director' && pathname.startsWith(HOST_DATA_PATH)) {
      const connSegment = pathname.slice(HOST_DATA_PATH.length)
      handleHostDataUpgrade(dependencies, dataSockets, dataResponseHeaders, upgrade, connSegment)
      return
    }
    if (config.role !== 'director' && pathname === HOST_CONTROL_PATH) {
      handleHostControlUpgrade(dependencies, controls, upgrade)
      return
    }
    rejectUpgrade(socket, 404, 'Not Found')
  })

  return {
    close: () => {
      controls.close()
      clients.close()
      dataSockets.close()
    }
  }
}
