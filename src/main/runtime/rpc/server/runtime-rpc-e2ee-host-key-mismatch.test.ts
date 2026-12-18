import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import nacl from 'tweetnacl'
import { afterEach, expect, it } from 'vitest'
import { parsePairingCode } from '../../../../shared/remote-runtime/pairing/pairing'
import { pairedRuntimeConnectionFromOffer } from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { RemoteRuntimeSharedControlConnection } from '../../../../shared/remote-runtime/control/remote-runtime-shared-control-connection'
import {
  classifyRelayChannelError,
  RelayRuntimeDialMemory
} from '../../../../shared/remote-runtime/control/remote-runtime-relay-dial-memory'
import { openRemoteRuntimePassthroughSocket } from '../../../../shared/remote-runtime/remote-runtime-passthrough-socket'
import { RemoteRuntimeClientError } from '../../../../shared/remote-runtime/remote-runtime-client-error'
import { sendRemoteRuntimeRequestOnOwnSocket } from '../../../../shared/remote-runtime/requests/remote-runtime-request-own-socket'
import { subscribeRemoteRuntimeTransport } from '../../../../shared/remote-runtime/requests/remote-runtime-subscription-transport'
import {
  HOST_KEY_MISMATCH_REASON,
  remoteRuntimeReadyError
} from '../../../../shared/remote-runtime/requests/remote-runtime-request-frames'
import { createPairedE2EEClientHandshake } from '../../../../shared/remote-runtime/e2ee/paired-e2ee-client-handshake'
import { NODE_PAIRED_E2EE_PRIMITIVES } from '../../../../shared/remote-runtime/e2ee/node/paired-e2ee-node-primitives'
import { PairedE2EEHostKeyMismatchError } from '../../../../shared/remote-runtime/relay/client/paired-e2ee-v2-physical-channel'
import { RelayOuterError } from '../../../../shared/remote-runtime/relay/client/relay-e2ee-link'
import { isDirectorResolutionFailure } from '../../../../shared/remote-runtime/relay/client/relay-director-fallback'
import { DesktopMobileE2EEV2Session } from '../mobile/e2ee/mobile-e2ee-v2-desktop-session'
import { writeNewE2EEKeypair } from './pairing/e2ee-keypair'
import { defineStreamingMethod } from '../core'
import { STATUS_METHODS } from '../methods/host-management/status'
import { TopoRuntimeService } from '../../topo-runtime'
import { TopoRuntimeRpcServer } from './runtime-rpc'

const METHODS = [
  ...STATUS_METHODS,
  defineStreamingMethod({
    name: 'test.watch',
    permission: 'workspace',
    share: 'not-shared',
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

function expectHostKeyMismatch(error: unknown): void {
  expect(error).toBeInstanceOf(RemoteRuntimeClientError)
  if (!(error instanceof RemoteRuntimeClientError)) {
    throw new Error('Expected RemoteRuntimeClientError')
  }
  expect(error.code).toBe('invalid_runtime_response')
  expect(error.pairingStage).toBe('host-identity')
  expect(error.data).toEqual({ reason: HOST_KEY_MISMATCH_REASON })
}

it('classifies a rotated host key as host_key_mismatch across direct transports while keeping unauthorized distinct', async () => {
  const userDataPath = mkdtempSync(join(tmpdir(), 'topo-host-key-mismatch-'))
  cleanups.push(() => rmSync(userDataPath, { recursive: true, force: true }))

  const server1 = new TopoRuntimeRpcServer({
    runtime: new TopoRuntimeService(),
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

  // Simulate server identity regeneration (fresh topo-e2ee-keypair.json) on an ephemeral port.
  writeNewE2EEKeypair(userDataPath)
  const server2 = new TopoRuntimeRpcServer({
    runtime: new TopoRuntimeService(),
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

  // 1. Latched client dialing rotated server via own-socket request (`topo status`).
  expectHostKeyMismatch(
    await sendRemoteRuntimeRequestOnOwnSocket(
      stalePinnedConnection,
      'status.get',
      null,
      5_000
    ).catch((error: unknown) => error)
  )

  // 2. Latched client dialing rotated server via shared control channel.
  const shared = new RemoteRuntimeSharedControlConnection(stalePinnedConnection)
  cleanups.push(() => shared.close())
  expectHostKeyMismatch(
    await shared.request('status.get', null, 5_000).catch((error: unknown) => error)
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
    ).catch((error: unknown) => error)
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

it('separates host_key_mismatch from malformed, unexpected, and downgrade ready verdicts and stops relay redials', () => {
  const pinnedHost = nacl.box.keyPair()
  const rotatedHost = nacl.box.keyPair()
  const handshake = createPairedE2EEClientHandshake({
    primitives: NODE_PAIRED_E2EE_PRIMITIVES,
    hostPublicKeyB64: Buffer.from(pinnedHost.publicKey).toString('base64'),
    framing: 'v2',
    transport: 'direct'
  })
  const hello: unknown = JSON.parse(handshake.helloText())

  expect(handshake.acceptReadyText('not-json')).toBe('invalid')
  expect(handshake.acceptReadyText(JSON.stringify({ type: 'something_else' }))).toBe('unexpected')
  const rotatedSession = DesktopMobileE2EEV2Session.create({
    hello,
    serverSecretKey: rotatedHost.secretKey,
    expectedContext: { transport: 'direct' }
  })
  expect(rotatedSession).not.toBeNull()
  expect(
    handshake.acceptReadyText(
      JSON.stringify({
        ...rotatedSession!.ready,
        clientNonceB64: Buffer.from(nacl.randomBytes(32)).toString('base64')
      })
    )
  ).toBe('unexpected')

  // Valid v2 ready for our hello carrying a different host public key is host_key_mismatch.
  expect(handshake.acceptReadyText(JSON.stringify(rotatedSession!.ready))).toBe('host_key_mismatch')
  expectHostKeyMismatch(remoteRuntimeReadyError('host_key_mismatch'))

  // Relay error classification and in-episode/director guards avoid immediate redials on host-key mismatch.
  const mismatch = new PairedE2EEHostKeyMismatchError()
  const mapped = classifyRelayChannelError(mismatch)
  expectHostKeyMismatch(mapped.clientError)
  expect(mapped.close).toBeUndefined()
  expect(isDirectorResolutionFailure(mismatch)).toBe(false)
  const memory = new RelayRuntimeDialMemory(
    () => 1_000,
    () => 0
  )
  const hostOffline = new RelayOuterError(4404)
  memory.noteDialFailed(hostOffline)
  memory.noteDialFailed(hostOffline)
  expect(memory.redialsWithinOfflineEpisode(hostOffline)).toBe(true)
  expect(memory.redialsWithinOfflineEpisode(mismatch)).toBe(false)

  // A later valid ready from the pinned host still succeeds on the same handshake.
  const pinnedSession = DesktopMobileE2EEV2Session.create({
    hello,
    serverSecretKey: pinnedHost.secretKey,
    expectedContext: { transport: 'direct' }
  })
  expect(pinnedSession).not.toBeNull()
  expect(handshake.acceptReadyText(JSON.stringify(pinnedSession!.ready))).toBe('accepted')
})
