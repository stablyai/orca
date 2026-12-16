// @orca-isolated-worker -- seals inline environment store placement and mocks socket transport.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeTreeSync } from '../../shared/file-write/windows-transient-lock-removal'
import {
  addEnvironmentFromPairingCode,
  listEnvironments
} from '../../shared/remote-runtime/host-store/runtime-environment-store-operations'
import {
  environmentStoreRunsInline,
  useInlineEnvironmentStoreForCli
} from '../../shared/remote-runtime/host-store/runtime-environment-store-execution'
import { PAIRING_OFFER_VERSION } from '../../shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import { encodePairingOffer } from '../../shared/remote-runtime/pairing/pairing'
import { pairedRuntimeConnectionToken } from '../../shared/remote-runtime/pairing/paired-runtime-connection'
import { RemoteRuntimeClientError } from '../../shared/remote-runtime/remote-runtime-client-error'
import {
  EXCHANGE_PAIRING_TICKET_METHOD,
  PAIRING_TICKET_EXCHANGE_RUNTIME_CAPABILITY
} from '../../shared/remote-runtime/pairing/ticket-exchange-capability'
import { ExchangePairingTicketParamsSchema } from '../../shared/remote-runtime/pairing/ticket-exchange-contract'
import { RUNTIME_PROTOCOL_VERSION } from '../../shared/remote-runtime/protocol/protocol-version'
import type { sendRemoteRuntimeRequestOnSocket } from '../../shared/remote-runtime/requests/remote-runtime-request-socket'
import { DeviceRegistry } from '../../main/runtime/rpc/server/pairing/device-registry'
import '../../main/runtime/rpc/server/pairing/mobile-pairing-files'

const { sendMock } = vi.hoisted(() => ({
  sendMock: vi.fn<typeof sendRemoteRuntimeRequestOnSocket>()
}))

vi.mock('../../shared/remote-runtime/requests/remote-runtime-request-socket', () => ({
  sendRemoteRuntimeRequestOnSocket: sendMock
}))

import { ENVIRONMENT_HANDLERS } from './environment'

const HOST_A_KEY = Buffer.alloc(32, 1).toString('base64')
const HOST_B_KEY = Buffer.alloc(32, 2).toString('base64')

function makePairingCode(publicKeyB64: string, deviceToken: string): string {
  return encodePairingOffer({
    v: PAIRING_OFFER_VERSION,
    endpoint: 'wss://remote.example/runtime',
    deviceToken,
    publicKeyB64,
    scope: 'runtime'
  })
}

describe('CLI environment add pairing ticket preservation', () => {
  let clientDir: string
  let hostDir: string

  beforeEach(() => {
    if (!environmentStoreRunsInline()) {
      useInlineEnvironmentStoreForCli()
    }
    clientDir = mkdtempSync(join(tmpdir(), 'orca-cli-pairing-client-'))
    hostDir = mkdtempSync(join(tmpdir(), 'orca-cli-pairing-host-'))
    sendMock.mockReset()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    removeTreeSync(clientDir)
    removeTreeSync(hostDir)
  })

  it('keeps a CLI environment add link untouched on nameTaken and retires it on retry', async () => {
    vi.stubEnv('ORCA_USER_DATA_PATH', clientDir)
    vi.spyOn(console, 'log').mockImplementation(() => {})
    addEnvironmentFromPairingCode(clientDir, {
      name: 'build',
      pairingCode: makePairingCode(HOST_A_KEY, 'existing-host-token')
    })
    const registry = new DeviceRegistry(hostDir)
    const link = registry.getOrCreatePendingDevice('Runtime', 'runtime')
    registry.updateLastSeen(link.deviceId)
    sendMock.mockImplementation(async (connection, method, params) => {
      const token = pairedRuntimeConnectionToken(connection)
      const device = registry.validateToken(token)
      if (!device) {
        throw new RemoteRuntimeClientError('unauthorized', 'unauthorized')
      }
      if (method === EXCHANGE_PAIRING_TICKET_METHOD) {
        const { deviceToken } = ExchangePairingTicketParamsSchema.parse(params)
        registry.exchangePairingTicket(device.deviceId, token, deviceToken)
        return {
          id: '1',
          ok: true,
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: exchange callers only inspect `ok`.
          result: { deviceId: device.deviceId } as never,
          _meta: { runtimeId: 'host-runtime-1' }
        }
      }
      return {
        id: '1',
        ok: true,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: status.get reply shape verified by exchangeCliPairingCode.
        result: {
          runtimeId: 'host-runtime-1',
          rendererGraphEpoch: 0,
          graphStatus: 'ready',
          authoritativeWindowId: null,
          liveTabCount: 0,
          liveLeafCount: 0,
          runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
          minCompatibleRuntimeClientVersion: RUNTIME_PROTOCOL_VERSION,
          capabilities: [PAIRING_TICKET_EXCHANGE_RUNTIME_CAPABILITY]
        } as never,
        _meta: { runtimeId: 'host-runtime-1' }
      }
    })
    const pairingCode = makePairingCode(HOST_B_KEY, link.token)

    await expect(
      ENVIRONMENT_HANDLERS['environment add']({
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: environment add only reads flags/json.
        client: {} as never,
        cwd: clientDir,
        flags: new Map([
          ['name', 'build'],
          ['pairing-code', pairingCode]
        ]),
        json: true
      })
    ).rejects.toThrow(/already exists/i)

    expect(registry.getDevice(link.deviceId)?.exchangeTokenHash).toBeUndefined()
    expect(registry.validateToken(link.token)?.deviceId).toBe(link.deviceId)

    await ENVIRONMENT_HANDLERS['environment add']({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: environment add only reads flags/json.
      client: {} as never,
      cwd: clientDir,
      flags: new Map([
        ['name', 'build-2'],
        ['pairing-code', pairingCode]
      ]),
      json: true
    })

    expect(registry.validateToken(link.token)).toBeNull()
    const stored = listEnvironments(clientDir).find((entry) => entry.name === 'build-2')
    const savedToken = stored?.endpoints[0]?.deviceToken
    expect(savedToken).toBeDefined()
    expect(savedToken).not.toBe(link.token)
    expect(registry.validateToken(savedToken!)?.deviceId).toBe(link.deviceId)
  })
})
