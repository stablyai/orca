import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import nacl from 'tweetnacl'
import { afterEach, expect, it } from 'vitest'
import { parsePairingCode } from '../../../../shared/remote-runtime/pairing/pairing'
import { pairedRuntimeConnectionFromOffer } from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { RemoteRuntimeSharedControlConnection } from '../../../../shared/remote-runtime/control/remote-runtime-shared-control-connection'
import { openRemoteRuntimePassthroughSocket } from '../../../../shared/remote-runtime/remote-runtime-passthrough-socket'
import { RemoteRuntimeClientError } from '../../../../shared/remote-runtime/remote-runtime-client-error'
import { sendRemoteRuntimeRequestOnOwnSocket } from '../../../../shared/remote-runtime/requests/remote-runtime-request-own-socket'
import { subscribeRemoteRuntimeTransport } from '../../../../shared/remote-runtime/requests/remote-runtime-subscription-transport'
import { HOST_KEY_MISMATCH_REASON } from '../../../../shared/remote-runtime/requests/remote-runtime-request-frames'
import { writeNewE2EEKeypair } from './pairing/e2ee-keypair'
import { defineStreamingMethod } from '../core'
import { STATUS_METHODS } from '../methods/host-management/status'
import { OrcaRuntimeService } from '../../orca-runtime'
import { OrcaRuntimeRpcServer } from './runtime-rpc'

const METHODS = [
  ...STATUS_METHODS,
  defineStreamingMethod({
    name: 'test.watch',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: (_params, { signal }, emit) =>
      new Promise<void>((resolve) => {
        emit({ watching: true })
        signal?.addEventListener('abort', () => resolve())
      })
  })
]

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
})

function expectHostKeyMismatch(
  error: unknown,
  expectedData: Record<string, unknown> = { reason: HOST_KEY_MISMATCH_REASON }
): void {
  expect(error).toBeInstanceOf(RemoteRuntimeClientError)
  if (!(error instanceof RemoteRuntimeClientError)) {
    throw new Error('Expected RemoteRuntimeClientError')
  }
  expect(error.code).toBe('invalid_runtime_response')
  expect(error.pairingStage).toBe('host-identity')
  expect(error.data).toEqual(expectedData)
}

it('classifies a rotated host key as host_key_mismatch across direct transports while keeping unauthorized distinct', async () => {
  const userDataPath = mkdtempSync(join(tmpdir(), 'orca-host-key-mismatch-'))
  cleanups.push(() => rmSync(userDataPath, { recursive: true, force: true }))

  const server1 = new OrcaRuntimeRpcServer({
    runtime: new OrcaRuntimeService(),
    userDataPath,
    enableWebSocket: true,
    wsPort: 0,
    methods: METHODS
  })
  await server1.start()
  cleanups.push(() => server1.stop().catch(() => {}))

  const offer = server1.createPairingOffer({ address: '127.0.0.1', scope: 'runtime', name: 'CLI' })
  if (!offer.available) {
    throw new Error('WebSocket pairing unavailable')
  }
  const savedConnection = pairedRuntimeConnectionFromOffer(parsePairingCode(offer.pairingUrl)!)

  // Initial connection succeeds and latches server1's public key to E2EE v2.
  const initialReply = await sendRemoteRuntimeRequestOnOwnSocket(
    savedConnection,
    'status.get',
    null,
    5_000
  )
  expect(initialReply.ok).toBe(true)
  await server1.stop()

  // Simulate server identity regeneration (fresh orca-e2ee-keypair.json) on an ephemeral port.
  writeNewE2EEKeypair(userDataPath)
  const server2 = new OrcaRuntimeRpcServer({
    runtime: new OrcaRuntimeService(),
    userDataPath,
    enableWebSocket: true,
    wsPort: 0,
    methods: METHODS
  })
  await server2.start()
  cleanups.push(() => server2.stop().catch(() => {}))

  const freshOffer = server2.createPairingOffer({
    address: '127.0.0.1',
    scope: 'runtime',
    name: 'CLI-2'
  })
  if (!freshOffer.available) {
    throw new Error('WebSocket pairing unavailable')
  }
  const freshConnection = pairedRuntimeConnectionFromOffer(parsePairingCode(freshOffer.pairingUrl)!)
  const stalePinnedConnection = { ...savedConnection, endpoint: freshConnection.endpoint }

  // 1. Latched client dialing rotated server via own-socket request (`orca status`).
  expectHostKeyMismatch(
    await sendRemoteRuntimeRequestOnOwnSocket(
      stalePinnedConnection,
      'status.get',
      null,
      5_000
    ).catch((error: unknown) => error),
    { reason: HOST_KEY_MISMATCH_REASON, requestSent: false }
  )

  // 2. Latched client dialing rotated server via shared control channel.
  const shared = new RemoteRuntimeSharedControlConnection(stalePinnedConnection)
  cleanups.push(() => shared.close())
  expectHostKeyMismatch(
    await shared.request('status.get', null, 5_000).catch((error: unknown) => error),
    { reason: HOST_KEY_MISMATCH_REASON, requestSent: false }
  )

  // 3. Latched client dialing rotated server via dedicated subscription socket.
  expectHostKeyMismatch(
    await subscribeRemoteRuntimeTransport(stalePinnedConnection, 'test.watch', null, 5_000, {
      onResponse: () => {},
      onError: () => {}
    }).catch((error: unknown) => error)
  )

  // 4. Latched client dialing rotated server via passthrough socket.
  expectHostKeyMismatch(
    await openRemoteRuntimePassthroughSocket(
      stalePinnedConnection,
      [],
      { onText: () => {}, onBinary: () => {}, onClose: () => {} },
      { timeoutMs: 5_000 }
    ).catch((error: unknown) => error)
  )

  // 5. Unlatched fresh client dialing with an unknown pinned host key.
  expectHostKeyMismatch(
    await sendRemoteRuntimeRequestOnOwnSocket(
      {
        ...freshConnection,
        hostPublicKeyB64: Buffer.from(nacl.box.keyPair().publicKey).toString('base64')
      },
      'status.get',
      null,
      5_000
    ).catch((error: unknown) => error),
    { reason: HOST_KEY_MISMATCH_REASON, requestSent: false }
  )

  // 6. Current host key + wrong device token still classifies as unauthorized.
  const badTokenError = await sendRemoteRuntimeRequestOnOwnSocket(
    { ...freshConnection, credential: { kind: 'token', deviceToken: 'wrong-token' } },
    'status.get',
    null,
    5_000
  ).catch((error: unknown) => error)
  expect(badTokenError).toBeInstanceOf(RemoteRuntimeClientError)
  if (badTokenError instanceof RemoteRuntimeClientError) {
    expect(badTokenError.code).toBe('unauthorized')
  }
})
