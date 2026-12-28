import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import nacl from 'tweetnacl'
import { afterEach, expect, it, vi } from 'vitest'
import { addManagedOrcadEnvironment } from '#shared/remote-runtime/host-store/runtime-environment-managed-orcad-store'
import { encodePairingOffer, parsePairingCode } from '#shared/remote-runtime/pairing/pairing'
import { pairedRuntimeConnectionFromOffer } from '#shared/remote-runtime/pairing/paired-runtime-connection'
import { RemoteRuntimeSharedControlConnection } from '#shared/remote-runtime/control/remote-runtime-shared-control-connection'
import { openRemoteRuntimePassthroughSocket } from '#shared/remote-runtime/remote-runtime-passthrough-socket'
import { RemoteRuntimeClientError } from '#shared/remote-runtime/remote-runtime-client-error'
import { sendRemoteRuntimeRequestOnOwnSocket } from '#shared/remote-runtime/requests/remote-runtime-request-own-socket'
import { subscribeRemoteRuntimeTransport } from '#shared/remote-runtime/requests/remote-runtime-subscription-transport'
import { HOST_KEY_MISMATCH_REASON } from '#shared/remote-runtime/requests/remote-runtime-request-frames'
import { writeNewE2EEKeypair } from './pairing/e2ee-keypair'
import { defineStreamingMethod } from '../core'
import type { Store } from '../../../persistence/loading-store/store'
import { disconnectRuntimeEnvironmentForUser } from '../../../ssh/application/ssh-host-user-disconnect'
import {
  createLoopbackSshConnection,
  installProfileAppEnvironment,
  linuxRemoteContext,
  openGuessedPort,
  reserveFreePort,
  runtimeMetadataAnswer
} from '../../../managed-server/lifecycle/orcad-guessed-port.test-support'
import { shutdownOrcadManagedTunnels } from '../../../managed-server/lifecycle/orcad-managed-tunnel'
import { getRuntimeEnvironmentStatusSnapshot } from '../../environments/connections/runtime-environment-request-connections'
import {
  invalidateRuntimeEnvironmentTransport,
  startSavedRuntimeEnvironments
} from '../../environments/saved-runtime-environments'
import { STATUS_METHODS } from '../methods/host-management/status'
import { OrcaRuntimeService } from '../../orca-runtime'
import { OrcaRuntimeRpcServer } from './runtime-rpc'

// What the SSH host of the managed-tunnel case answers; everything above SSH is real.
const sshHost = vi.hoisted(() => ({ target: {}, connection: {}, portFile: '' }))
vi.mock('../../../ssh/targets/ssh-target-registry', async (original) => ({
  ...(await original<object>()),
  getSshTargetRegistryStore: () => ({ getTarget: () => sshHost.target }),
  getSshConnectionManager: () => ({
    connect: async () => sshHost.connection,
    getConnection: () => sshHost.connection,
    getState: () => ({ status: 'connected' })
  })
}))
vi.mock('../../../managed-server/install/orcad-remote-context', async (original) => ({
  ...(await original<object>()),
  resolveOrcadRemoteContext: async (target: object, connection: object) =>
    linuxRemoteContext(target, connection)
}))
vi.mock('../../../managed-server/install/orcad-remote-runtime-control', async (original) => ({
  ...(await original<object>()),
  execOrcadRemote: async (_target: object, command: string) =>
    command.includes('orca-runtime.json') ? sshHost.portFile : ''
}))
vi.mock('../../../managed-server/lifecycle/orcad-managed-wake', async (original) => ({
  ...(await original<object>()),
  wakeStoppedManagedOrcad: async () => ({ outcome: 'serving' })
}))
vi.mock('../../environments/catalog/runtime-environment-preference', async (original) => ({
  ...(await original<object>()),
  watchRuntimeEnvironmentPreference: () => () => {}
}))
vi.mock('../../../managed-server/lifecycle/orcad-managed-update-on-restore', () => ({
  updateManagedOrcadOnRestore: async () => {},
  redeployStoppedManagedOrcad: async () => false
}))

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

it('returns to the paired server by itself after its guessed tunnel port reached another Orca (#88425)', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'orca-guessed-port-'))
  cleanups.push(() => rmSync(profile, { recursive: true, force: true }))
  installProfileAppEnvironment(profile)
  const startServer = async () => {
    const server = new OrcaRuntimeRpcServer({
      runtime: new OrcaRuntimeService(),
      userDataPath: mkdtempSync(join(profile, 'server-')),
      enableWebSocket: true,
      wsPort: 0,
      methods: METHODS
    })
    await server.start()
    cleanups.push(() => server.stop().catch(() => {}))
    const created = server.createPairingOffer({ address: '127.0.0.1', scope: 'runtime', name: 'd' })
    const offer = created.available ? parsePairingCode(created.pairingUrl) : null
    if (!offer) {
      throw new Error('WebSocket pairing unavailable')
    }
    return { offer, port: Number(new URL(offer.endpoint).port) }
  }
  const paired = await startServer()
  const other = await startServer()

  // The guessed port drops connections until its identity check gave up, then the other Orca has it.
  const guessed = await openGuessedPort(other.port)
  cleanups.push(() => void guessed.server.close())
  const localPort = await reserveFreePort()
  const warn = vi.spyOn(console, 'warn').mockImplementation((message) => {
    guessed.otherAnswers ||= String(message).includes('did not answer through its tunnel')
  })
  cleanups.push(() => warn.mockRestore())

  const id = 'guessed-port-host'
  sshHost.target = { id: 'ssh-1', label: 'host', generation: 1, orcadFence: { environmentId: id } }
  sshHost.connection = createLoopbackSshConnection()
  await addManagedOrcadEnvironment(profile, {
    id,
    name: 'host',
    pairingCode: encodePairingOffer({
      ...paired.offer,
      endpoint: `ws://127.0.0.1:${localPort}`
    }),
    orcadDeployment: {
      sshTargetId: 'ssh-1',
      sshTargetGeneration: 1,
      localPort,
      remotePort: guessed.port
    }
  })
  const store: Store = Object.assign(Object.create(null), { getSshTargets: () => [] })
  void startSavedRuntimeEnvironments(store, () => {}).catch(() => {})
  cleanups.push(async () => {
    await disconnectRuntimeEnvironmentForUser(id, {
      userDataPath: profile,
      invalidateTransport: invalidateRuntimeEnvironmentTransport
    })
    await shutdownOrcadManagedTunnels()
  })

  // The status check failed on the other Orca; from here on the port file names the paired one.
  await vi.waitFor(
    () => {
      expect(guessed.reachedOther).toBeGreaterThan(0)
      expect(getRuntimeEnvironmentStatusSnapshot(id)?.verification).toMatch(/blocked|unavailable/)
    },
    { timeout: 20_000 }
  )
  sshHost.portFile = runtimeMetadataAnswer(paired.port)

  await vi.waitFor(
    () =>
      expect(getRuntimeEnvironmentStatusSnapshot(id)).toMatchObject({
        verification: 'verified',
        transport: 'ready'
      }),
    { timeout: 20_000 }
  )
}, 60_000)
