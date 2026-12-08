// @orca-isolated-worker -- seals inline environment store placement and mocks socket transport.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeTreeSync } from '../../../../shared/file-write/windows-transient-lock-removal'
import {
  addEnvironmentFromPairingCode,
  listEnvironments
} from '../../../../shared/remote-runtime/host-store/runtime-environment-store-operations'
import { addManagedOrcadEnvironment } from '../../../../shared/remote-runtime/host-store/runtime-environment-managed-orcad-operations'
import {
  environmentStoreRunsInline,
  useInlineEnvironmentStoreForCli
} from '../../../../shared/remote-runtime/host-store/runtime-environment-store-execution'
import {
  PAIRING_OFFER_VERSION,
  type PairingOffer
} from '../../../../shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import {
  encodePairingOffer,
  parsePairingCode
} from '../../../../shared/remote-runtime/pairing/pairing'
import { pairedRuntimeConnectionToken } from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { exchangeRemotePairingTicket } from '../../../../shared/remote-runtime/pairing/remote-pairing-ticket-exchange'
import { RemoteRuntimeClientError } from '../../../../shared/remote-runtime/remote-runtime-client-error'
import {
  EXCHANGE_PAIRING_TICKET_METHOD,
  PAIRING_TICKET_EXCHANGE_RUNTIME_CAPABILITY
} from '../../../../shared/remote-runtime/pairing/ticket-exchange-capability'
import { ExchangePairingTicketParamsSchema } from '../../../../shared/remote-runtime/pairing/ticket-exchange-contract'
import { RUNTIME_PROTOCOL_VERSION } from '../../../../shared/remote-runtime/protocol/protocol-version'
import type { sendRemoteRuntimeRequestOnSocket } from '../../../../shared/remote-runtime/requests/remote-runtime-request-socket'
import { DeviceRegistry } from '../../../runtime/rpc/server/pairing/device-registry'
import '../../../runtime/rpc/server/pairing/mobile-pairing-files'

const { sendMock } = vi.hoisted(() => ({
  sendMock: vi.fn<typeof sendRemoteRuntimeRequestOnSocket>()
}))

vi.mock('../../../../shared/remote-runtime/requests/remote-runtime-request-socket', () => ({
  sendRemoteRuntimeRequestOnSocket: sendMock
}))

import {
  verifyAndAddRuntimeEnvironmentFromPairingCode,
  verifyAndRepairRuntimeEnvironmentFromPairingCode
} from './runtime-environment-pairing-verification'

const HOST_A_KEY = Buffer.alloc(32, 1).toString('base64')
const HOST_B_KEY = Buffer.alloc(32, 2).toString('base64')

function makePairingCode(
  publicKeyB64: string,
  deviceToken: string,
  endpoint = 'wss://remote.example/runtime'
): string {
  return encodePairingOffer({
    v: PAIRING_OFFER_VERSION,
    endpoint,
    deviceToken,
    publicKeyB64,
    scope: 'runtime'
  })
}

function wireRegistryTransport(registry: DeviceRegistry): void {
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
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: status.get reply shape verified by verifyRemotePairingRuntimeStatus.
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
}

describe('pairing ticket preservation on save failure', () => {
  let clientDir: string
  let hostDir: string

  beforeEach(() => {
    if (!environmentStoreRunsInline()) {
      useInlineEnvironmentStoreForCli()
    }
    clientDir = mkdtempSync(join(tmpdir(), 'orca-pairing-client-'))
    hostDir = mkdtempSync(join(tmpdir(), 'orca-pairing-host-'))
    sendMock.mockReset()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    removeTreeSync(clientDir)
    removeTreeSync(hostDir)
  })

  it('keeps a desktop Add server link untouched on nameTaken and retires it on retry', async () => {
    addEnvironmentFromPairingCode(clientDir, {
      name: 'build',
      pairingCode: makePairingCode(HOST_A_KEY, 'existing-host-token')
    })
    const registry = new DeviceRegistry(hostDir)
    const link = registry.getOrCreatePendingDevice('Runtime', 'runtime')
    registry.updateLastSeen(link.deviceId)
    wireRegistryTransport(registry)
    const pairingCode = makePairingCode(HOST_B_KEY, link.token)

    const failed = await verifyAndAddRuntimeEnvironmentFromPairingCode(clientDir, {
      name: 'build',
      pairingCode
    })
    expect(failed).toMatchObject({
      ok: false,
      kind: 'environment-save-failed',
      errorCode: 'nameTaken'
    })
    expect(registry.getDevice(link.deviceId)?.exchangeTokenHash).toBeUndefined()
    expect(registry.validateToken(link.token)?.deviceId).toBe(link.deviceId)

    const saved = await verifyAndAddRuntimeEnvironmentFromPairingCode(clientDir, {
      name: 'build-2',
      pairingCode
    })
    expect(saved.ok).toBe(true)
    // Original link must be retired on retry, and the saved credential must be the exchanged token.
    expect(registry.validateToken(link.token)).toBeNull()
    const stored = listEnvironments(clientDir).find((entry) => entry.name === 'build-2')
    const savedToken = stored?.endpoints[0]?.deviceToken
    expect(savedToken).toBeDefined()
    expect(savedToken).not.toBe(link.token)
    expect(registry.validateToken(savedToken!)?.deviceId).toBe(link.deviceId)
  })

  it('keeps a desktop Repair link untouched when the saved server rejects replacement', async () => {
    const managed = addManagedOrcadEnvironment(clientDir, {
      id: 'managed-box',
      name: 'managed-box',
      pairingCode: makePairingCode(HOST_B_KEY, 'old-managed-token', 'ws://127.0.0.1:41000/runtime'),
      orcadDeployment: {
        sshTargetId: 'ssh-target-1',
        sshTargetGeneration: 1,
        localPort: 41000,
        remotePort: 6768
      }
    })
    const registry = new DeviceRegistry(hostDir)
    const link = registry.getOrCreatePendingDevice('Runtime', 'runtime')
    registry.updateLastSeen(link.deviceId)
    wireRegistryTransport(registry)

    const failed = await verifyAndRepairRuntimeEnvironmentFromPairingCode(clientDir, {
      selector: managed.id,
      pairingCode: makePairingCode(HOST_B_KEY, link.token)
    })
    expect(failed).toMatchObject({
      ok: false,
      kind: 'environment-save-failed',
      errorCode: 'managedDeployment'
    })
    expect(registry.getDevice(link.deviceId)?.exchangeTokenHash).toBeUndefined()
    expect(registry.validateToken(link.token)?.deviceId).toBe(link.deviceId)
  })

  it('reuses an unconfirmed proposal on retry and retires the original link only on confirm()', async () => {
    const registry = new DeviceRegistry(hostDir)
    const link = registry.getOrCreatePendingDevice('Runtime', 'runtime')
    registry.updateLastSeen(link.deviceId)
    wireRegistryTransport(registry)
    const offer: PairingOffer = {
      v: PAIRING_OFFER_VERSION,
      endpoint: 'wss://remote.example/runtime',
      deviceToken: link.token,
      publicKeyB64: HOST_B_KEY,
      scope: 'runtime'
    }
    const rawPairingCode = makePairingCode(HOST_B_KEY, link.token)

    // First attempt succeeds at exchange, but local save fails before confirm().
    const first = await exchangeRemotePairingTicket({
      pairingCode: rawPairingCode,
      offer,
      hostCapabilities: [PAIRING_TICKET_EXCHANGE_RUNTIME_CAPABILITY]
    })
    expect(registry.validateToken(link.token)?.deviceId).toBe(link.deviceId)

    // Retry must reuse the pending proposal so the host accepts idempotently and confirm() retires the link.
    const retry = await exchangeRemotePairingTicket({
      pairingCode: rawPairingCode,
      offer,
      hostCapabilities: [PAIRING_TICKET_EXCHANGE_RUNTIME_CAPABILITY]
    })
    expect(retry.pairingCode).toBe(first.pairingCode)

    await retry.confirm()
    expect(registry.validateToken(link.token)).toBeNull()
    const savedToken = parsePairingCode(retry.pairingCode)!.deviceToken
    expect(savedToken).not.toBe(link.token)
    expect(registry.validateToken(savedToken)?.deviceId).toBe(link.deviceId)
  })
})
