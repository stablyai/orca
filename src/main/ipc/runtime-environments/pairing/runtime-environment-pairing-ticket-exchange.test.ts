// @orca-isolated-worker -- uses inline environment store and closes process-wide store owner.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { removeTempDirs } from '../../../../shared/testing/remove-temp-dirs.test-support'
import {
  addEnvironmentFromPairingCode,
  listEnvironments
} from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import {
  closeEnvironmentStore,
  useInlineEnvironmentStoreForCli
} from '../../../../shared/remote-runtime/host-store/runtime-environment-store-worker-client'
import { encodePairingOffer } from '../../../../shared/remote-runtime/pairing/pairing'
import { pairedRuntimeConnectionToken } from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { RemoteRuntimeClientError } from '../../../../shared/remote-runtime/remote-runtime-client-error'
import {
  EXCHANGE_PAIRING_TICKET_METHOD,
  PAIRING_TICKET_EXCHANGE_RUNTIME_CAPABILITY
} from '../../../../shared/remote-runtime/pairing/ticket-exchange-capability'
import { ExchangePairingTicketParamsSchema } from '../../../../shared/remote-runtime/pairing/ticket-exchange-contract'
import { RUNTIME_PROTOCOL_VERSION } from '../../../../shared/remote-runtime/protocol/protocol-version'
import type { sendRemoteRuntimeRequestOnSocket } from '../../../../shared/remote-runtime/requests/remote-runtime-request-socket'
import { DeviceRegistry } from '../../../runtime/rpc/server/pairing/device-registry'
import { verifyAndAddRuntimeEnvironmentFromPairingCode } from './runtime-environment-pairing-verification'

const { send } = vi.hoisted(() => ({ send: vi.fn<typeof sendRemoteRuntimeRequestOnSocket>() }))
vi.mock('../../../../shared/remote-runtime/requests/remote-runtime-request-socket', () => ({
  sendRemoteRuntimeRequestOnSocket: send
}))

const tempDirs: string[] = []

function pairingCode(seed: number, deviceToken: string): string {
  return encodePairingOffer({
    v: 2,
    endpoint: `wss://host-${seed}.example/runtime`,
    publicKeyB64: Buffer.alloc(32, seed).toString('base64'),
    deviceToken,
    scope: 'runtime'
  })
}

// The host side is the real registry; only the socket between the two is in-process.
function serveFrom(registry: DeviceRegistry): void {
  send.mockImplementation(async (connection, method, params) => {
    const token = pairedRuntimeConnectionToken(connection)
    const device = registry.validateToken(token)
    if (!device) {
      throw new RemoteRuntimeClientError('unauthorized', 'unauthorized')
    }
    if (method === EXCHANGE_PAIRING_TICKET_METHOD) {
      const { deviceToken } = ExchangePairingTicketParamsSchema.parse(params)
      registry.exchangePairingTicket(device.deviceId, token, deviceToken)
    }
    const status = {
      runtimeId: 'host-runtime',
      rendererGraphEpoch: 0,
      graphStatus: 'ready',
      authoritativeWindowId: null,
      liveTabCount: 0,
      liveLeafCount: 0,
      runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
      minCompatibleRuntimeClientVersion: RUNTIME_PROTOCOL_VERSION,
      capabilities: [PAIRING_TICKET_EXCHANGE_RUNTIME_CAPABILITY],
      deviceId: device.deviceId
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: callers read status.get or only `ok` of the exchange reply.
    return { id: '1', ok: true, result: status as never, _meta: { runtimeId: 'host-runtime' } }
  })
}

beforeAll(() => {
  useInlineEnvironmentStoreForCli()
})

beforeEach(() => {
  send.mockReset()
})

afterEach(async () => {
  await removeTempDirs(tempDirs.splice(0))
})

afterAll(async () => {
  await closeEnvironmentStore()
})

it('keeps a single-use link unused when the save is refused, and retires it once a retry saves', async () => {
  const clientDir = mkdtempSync(join(tmpdir(), 'orca-pairing-client-'))
  const hostDir = mkdtempSync(join(tmpdir(), 'orca-pairing-host-'))
  tempDirs.push(clientDir, hostDir)
  await addEnvironmentFromPairingCode(clientDir, {
    name: 'build',
    pairingCode: pairingCode(1, 'other-host-token')
  })
  const registry = new DeviceRegistry(hostDir)
  const link = registry.getOrCreatePendingDevice('Runtime', 'runtime')
  registry.updateLastSeen(link.deviceId)
  serveFrom(registry)
  const code = pairingCode(2, link.token)

  const refused = await verifyAndAddRuntimeEnvironmentFromPairingCode(clientDir, {
    name: 'build',
    pairingCode: code
  })
  expect(refused).toMatchObject({ ok: false, errorCode: 'nameTaken' })
  expect(registry.getDevice(link.deviceId)?.exchangeTokenHash).toBeUndefined()
  expect(registry.validateToken(link.token)?.deviceId).toBe(link.deviceId)

  const saved = await verifyAndAddRuntimeEnvironmentFromPairingCode(clientDir, {
    name: 'build-2',
    pairingCode: code
  })
  expect(saved.ok).toBe(true)
  const savedToken = (await listEnvironments(clientDir)).find((entry) => entry.name === 'build-2')
    ?.endpoints[0]?.deviceToken
  expect(savedToken).not.toBe(link.token)
  // Before the saved token signs in here: that sign-in would itself retire the link.
  expect(registry.validateToken(link.token)).toBeNull()
  expect(registry.validateToken(savedToken ?? '')?.deviceId).toBe(link.deviceId)
})

it('does not overwrite a newer pairing saved while ticket exchange is in flight', async () => {
  const clientDir = mkdtempSync(join(tmpdir(), 'orca-pairing-client-'))
  const hostDir = mkdtempSync(join(tmpdir(), 'orca-pairing-host-'))
  tempDirs.push(clientDir, hostDir)
  const registry = new DeviceRegistry(hostDir)
  const linkA = registry.getOrCreatePendingDevice('Runtime', 'runtime')
  // Mark A seen first so the second pending device is a distinct pairing, not the reused offer.
  registry.updateLastSeen(linkA.deviceId)
  const linkB = registry.getOrCreatePendingDevice('Runtime', 'runtime')
  registry.updateLastSeen(linkB.deviceId)
  expect(linkB.deviceId).not.toBe(linkA.deviceId)
  expect(linkB.token).not.toBe(linkA.token)
  const codeA = pairingCode(2, linkA.token)
  const codeB = pairingCode(2, linkB.token)

  let raced = false
  serveFrom(registry)
  const baseSend = send.getMockImplementation()!
  send.mockImplementation(async (connection, method, params, ...rest) => {
    const reply = await baseSend(connection, method, params, ...rest)
    if (method === EXCHANGE_PAIRING_TICKET_METHOD && !raced) {
      raced = true
      const newer = await verifyAndAddRuntimeEnvironmentFromPairingCode(clientDir, {
        name: 'build',
        pairingCode: codeB
      })
      expect(newer.ok).toBe(true)
    }
    return reply
  })

  const first = await verifyAndAddRuntimeEnvironmentFromPairingCode(clientDir, {
    name: 'build',
    pairingCode: codeA
  })
  expect(first.ok).toBe(true)
  const savedToken = (await listEnvironments(clientDir)).find((entry) => entry.name === 'build')
    ?.endpoints[0]?.deviceToken
  // The newer pairing (B) won and was exchanged; A's delayed exchange write did not clobber it.
  expect(registry.validateToken(savedToken ?? '')?.deviceId).toBe(linkB.deviceId)
})
