import { afterEach, describe, expect, it, vi } from 'vitest'
import { encodePairingOffer } from '../../../../../shared/remote-runtime/pairing/pairing'
import { RUNTIME_PROTOCOL_VERSION } from '../../../../../shared/remote-runtime/protocol/protocol-version'

const mocks = vi.hoisted(() => ({
  clientCall: vi.fn(),
  clientClose: vi.fn(),
  saveStored: vi.fn(),
  acceptVerified: vi.fn(),
  closeActiveClients: vi.fn()
}))

vi.mock('../../runtime/client/web-runtime-client', () => ({
  WebRuntimeClient: class {
    call(...args: unknown[]) {
      return mocks.clientCall(...args)
    }
    close() {
      mocks.clientClose()
    }
  }
}))
vi.mock('../../pairing/web-runtime-environment', () => ({
  createStoredWebRuntimeEnvironment: (args: {
    name: string
    offer: { endpoint: string; deviceToken: string; publicKeyB64: string }
  }) => ({
    id: 'web-1',
    name: args.name,
    createdAt: 1,
    updatedAt: 1,
    lastUsedAt: null,
    runtimeId: null,
    preferredEndpointId: 'ws-web-1',
    endpoints: [
      {
        id: 'ws-web-1',
        kind: 'websocket',
        label: 'WebSocket',
        endpoint: args.offer.endpoint,
        deviceToken: args.offer.deviceToken,
        publicKeyB64: args.offer.publicKeyB64
      }
    ]
  }),
  redactStoredWebRuntimeEnvironment: (environment: unknown) => environment,
  saveStoredWebRuntimeEnvironment: mocks.saveStored
}))
vi.mock('../../runtime/client/web-runtime-calls', () => ({
  callEnvironmentEnvelope: vi.fn(),
  callWebRuntimeEnvironment: vi.fn(),
  getWebRuntimeStatus: vi.fn()
}))
vi.mock('../../runtime/client/web-runtime-session', () => ({
  closeActiveRuntimeClients: mocks.closeActiveClients,
  subscribeWebRuntimeStatus: vi.fn(() => () => {}),
  readWebRuntimeStatusSnapshots: vi.fn(() => []),
  disconnectActiveRuntimeEnvironment: vi.fn(),
  getClientForEnvironment: vi.fn(() => ({
    statusOwner: { acceptVerified: mocks.acceptVerified }
  })),
  manuallyDisconnectedEnvironmentIds: new Set<string>(),
  removeActiveRuntimeEnvironment: vi.fn(),
  requireActiveEnvironmentOrNull: vi.fn(() => null),
  resolveEnvironment: vi.fn(),
  webRuntimeState: { activeEnvironment: null }
}))
vi.mock('./web-runtime-subscription', () => ({
  createWebRuntimeEnvironmentSubscriber: vi.fn(() => vi.fn())
}))

import { createRuntimeEnvironmentsApi } from './web-runtime-environments-api'

const PAIRING_CODE = encodePairingOffer({
  v: 2,
  endpoint: 'ws://192.168.1.25:41000/runtime',
  deviceToken: 'pairing-token',
  publicKeyB64: Buffer.alloc(32, 7).toString('base64'),
  scope: 'runtime'
})

const HOST_STATUS = {
  runtimeId: 'runtime-1',
  runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
  rendererGraphEpoch: 0,
  graphStatus: 'ready',
  authoritativeWindowId: null,
  liveTabCount: 0,
  liveLeafCount: 0,
  capabilities: []
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((settle) => {
    resolve = settle
  })
  return { promise, resolve }
}

function pendingStatus() {
  const response = deferred<{ ok: true; result: typeof HOST_STATUS }>()
  let signal: AbortSignal | undefined
  mocks.clientCall.mockImplementation(
    (_method: string, _params: unknown, options?: { signal?: AbortSignal }) => {
      signal = options?.signal
      return new Promise((resolve, reject) => {
        const onAbort = (): void => {
          const error = new Error('aborted')
          error.name = 'AbortError'
          reject(error)
        }
        if (options?.signal?.aborted) {
          onAbort()
          return
        }
        options?.signal?.addEventListener('abort', onAbort, { once: true })
        response.promise.then(resolve, reject)
      })
    }
  )
  return { response, getSignal: () => signal }
}

afterEach(() => {
  vi.clearAllMocks()
})

describe('web runtime environments pairing verification cancellation', () => {
  it('rejects a duplicate in-flight request id without replacing the first attempt', async () => {
    const first = pendingStatus()
    const api = createRuntimeEnvironmentsApi()
    const firstResult = api.verifyAndAddFromPairingCode({
      name: 'Office',
      pairingCode: PAIRING_CODE,
      requestId: 'web-req-1',
      cancelToken: 'token-first'
    })

    await expect(
      api.verifyAndAddFromPairingCode({
        name: 'Office',
        pairingCode: PAIRING_CODE,
        requestId: 'web-req-1',
        cancelToken: 'token-second'
      })
    ).rejects.toThrow('already in use')
    expect(mocks.clientCall).toHaveBeenCalledTimes(1)

    await expect(
      api.cancelVerifyAndAddFromPairingCode({
        requestId: 'web-req-1',
        cancelToken: 'token-first'
      })
    ).resolves.toBe('cancelled')
    await expect(firstResult).resolves.toMatchObject({ ok: false, kind: 'cancelled' })
    expect(first.getSignal()?.aborted).toBe(true)
    expect(mocks.saveStored).not.toHaveBeenCalled()
  })

  it('does not let an old cancel token stop a successor that reuses the request id', async () => {
    const api = createRuntimeEnvironmentsApi()
    const first = pendingStatus()
    const firstResult = api.verifyAndAddFromPairingCode({
      name: 'Office',
      pairingCode: PAIRING_CODE,
      requestId: 'web-req-2',
      cancelToken: 'token-old'
    })
    first.response.resolve({ ok: true, result: HOST_STATUS })
    await expect(firstResult).resolves.toMatchObject({ ok: true })
    expect(mocks.saveStored).toHaveBeenCalledTimes(1)

    const second = pendingStatus()
    const secondResult = api.verifyAndAddFromPairingCode({
      name: 'Office',
      pairingCode: PAIRING_CODE,
      requestId: 'web-req-2',
      cancelToken: 'token-new'
    })
    await expect(
      api.cancelVerifyAndAddFromPairingCode({
        requestId: 'web-req-2',
        cancelToken: 'token-old'
      })
    ).resolves.toBe('not-found')
    expect(second.getSignal()?.aborted).toBe(false)

    second.response.resolve({ ok: true, result: HOST_STATUS })
    await expect(secondResult).resolves.toMatchObject({ ok: true })
    expect(mocks.saveStored).toHaveBeenCalledTimes(2)

    const third = pendingStatus()
    const thirdResult = api.verifyAndAddFromPairingCode({
      name: 'Office',
      pairingCode: PAIRING_CODE,
      requestId: 'web-req-2',
      cancelToken: 'token-third'
    })
    await expect(
      api.cancelVerifyAndAddFromPairingCode({
        requestId: 'web-req-2',
        cancelToken: 'token-third'
      })
    ).resolves.toBe('cancelled')
    await expect(thirdResult).resolves.toMatchObject({ ok: false, kind: 'cancelled' })
    expect(third.getSignal()?.aborted).toBe(true)
    expect(mocks.saveStored).toHaveBeenCalledTimes(2)
  })
})
