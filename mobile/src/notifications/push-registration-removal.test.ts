import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UnvalidatedRpcRequestPort } from '../transport/rpc/unvalidated-rpc-request-port'
import type { RpcResponse } from '../transport/rpc/rpc-wire-types'

const storage = new Map<string, string>()

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: vi.fn(async (key: string) => storage.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => {
      storage.set(key, value)
    })
  }
}))

vi.mock('react-native', () => ({
  AppState: {
    currentState: 'active',
    addEventListener: vi.fn(() => ({ remove: vi.fn() }))
  },
  Platform: { OS: 'ios' }
}))

vi.mock('expo-notifications', () => ({
  getDevicePushTokenAsync: vi.fn(async () => ({ type: 'ios', data: 'apns-token-1' })),
  addPushTokenListener: vi.fn(() => ({ remove: vi.fn() })),
  setBadgeCountAsync: vi.fn(async () => true),
  setNotificationChannelAsync: vi.fn(async () => null),
  AndroidImportance: { HIGH: 4 }
}))

type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void }

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 30; i++) {
    await Promise.resolve()
  }
}

describe('unregisterPushForRemovedHost', () => {
  beforeEach(() => {
    vi.resetModules()
    storage.clear()
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  it('sends unregister immediately while registerPush is stalled and ignores the late register reply', async () => {
    const pushRegistration = await import('./push-registration')
    const { loadRemotePushHostRegistrations } = await import('../storage/preferences')

    const registerReply = createDeferred<RpcResponse>()
    const registerSent = createDeferred<void>()
    const unregisterReply = createDeferred<RpcResponse>()
    const unregisterSent = createDeferred<void>()
    let unregisterCalls = 0
    let nextId = 1

    const client: UnvalidatedRpcRequestPort = {
      sendRequest: (method) => {
        const id = String(nextId++)
        if (method === 'status.get') {
          return Promise.resolve({
            id,
            ok: true,
            result: { capabilities: ['notifications.remote-push.v1'] }
          })
        }
        if (method === 'notifications.registerPush') {
          registerSent.resolve()
          return registerReply.promise
        }
        if (method === 'notifications.unregisterPush') {
          unregisterCalls++
          unregisterSent.resolve()
          return unregisterReply.promise
        }
        return Promise.resolve({ id, ok: true, result: {} })
      }
    }

    await pushRegistration.setRemotePushEnabled(true)
    pushRegistration.attachPushRegistration('host-slow', client)
    await registerSent.promise

    const removePromise = pushRegistration.unregisterPushForRemovedHost('host-slow')
    await unregisterSent.promise
    expect(unregisterCalls).toBe(1)

    unregisterReply.resolve({ id: 'unreg', ok: true, result: { unregistered: true } })
    await removePromise

    // When the stalled registerPush finishes later, the removed computer must not come back.
    registerReply.resolve({ id: 'late-reg', ok: true, result: { registered: true } })
    await flushMicrotasks()

    expect(pushRegistration.getHostPushSupported('host-slow')).toBeNull()
    expect(await loadRemotePushHostRegistrations()).toEqual({
      registeredHostIds: [],
      pendingUnregisterHostIds: []
    })
  })
})
