import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  SendRequestOptions,
  UnvalidatedRpcRequestPort
} from '../transport/rpc/unvalidated-rpc-request-port'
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

type Deferred<T> = {
  promise: Promise<T>
  resolve: (value: T) => void
}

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
    vi.useFakeTimers()
    vi.resetModules()
    storage.clear()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.clearAllMocks()
  })

  it('bounds stalled queue work to 2s and keeps late queue completion from reviving the host', async () => {
    const pushRegistration = await import('./push-registration')
    const { loadRemotePushHostRegistrations } = await import('../storage/preferences')

    const registerCalls: Array<Deferred<RpcResponse>> = []
    const unregisterCalls: Array<{
      options: SendRequestOptions | undefined
      reply: Deferred<RpcResponse>
    }> = []
    let notifyRegister: (() => void) | null = null
    const waitForRegister = () =>
      new Promise<void>((resolve) => {
        if (registerCalls.length > 0) {
          resolve()
          return
        }
        notifyRegister = () => {
          notifyRegister = null
          resolve()
        }
      })
    let nextId = 1

    const client: UnvalidatedRpcRequestPort = {
      sendRequest: (method, _params, options) => {
        const id = String(nextId++)
        if (method === 'status.get') {
          return Promise.resolve({
            id,
            ok: true,
            result: { capabilities: ['notifications.remote-push.v1'] }
          })
        }
        if (method === 'notifications.registerPush') {
          const reply = createDeferred<RpcResponse>()
          registerCalls.push(reply)
          notifyRegister?.()
          return reply.promise
        }
        if (method === 'notifications.unregisterPush') {
          const reply = createDeferred<RpcResponse>()
          unregisterCalls.push({ options, reply })
          return reply.promise
        }
        return Promise.resolve({ id, ok: true, result: {} })
      }
    }

    await pushRegistration.setRemotePushEnabled(true)
    const firstRegister = waitForRegister()
    pushRegistration.attachPushRegistration('host-slow', client)
    await firstRegister

    // Remove the host while its in-flight registerPush RPC is still stuck on state.chain.
    let settled = false
    const removePromise = pushRegistration.unregisterPushForRemovedHost('host-slow').then(() => {
      settled = true
    })

    await vi.advanceTimersByTimeAsync(1_999)
    expect(settled).toBe(false)

    await vi.advanceTimersByTimeAsync(1)
    await flushMicrotasks()
    expect(settled).toBe(true)
    await removePromise

    // When the stalled registerPush finishes later, it must not revive the removed host or send a late unregister.
    registerCalls[0].resolve({ id: 'late-register', ok: true, result: { registered: true } })
    await flushMicrotasks()

    expect(unregisterCalls).toHaveLength(0)
    expect(pushRegistration.getHostPushSupported('host-slow')).toBeNull()
    expect(await loadRemotePushHostRegistrations()).toEqual({
      registeredHostIds: [],
      pendingUnregisterHostIds: []
    })
  })

  it('shares the single 2s budget across queue wait and unregisterPush', async () => {
    const pushRegistration = await import('./push-registration')

    const registerCalls: Array<Deferred<RpcResponse>> = []
    const unregisterCalls: Array<{
      options: SendRequestOptions | undefined
      reply: Deferred<RpcResponse>
    }> = []
    let notifyRegister: (() => void) | null = null
    const waitForRegister = () =>
      new Promise<void>((resolve) => {
        if (registerCalls.length > 0) {
          resolve()
          return
        }
        notifyRegister = () => {
          notifyRegister = null
          resolve()
        }
      })
    let nextId = 1

    const client: UnvalidatedRpcRequestPort = {
      sendRequest: (method, _params, options) => {
        const id = String(nextId++)
        if (method === 'status.get') {
          return Promise.resolve({
            id,
            ok: true,
            result: { capabilities: ['notifications.remote-push.v1'] }
          })
        }
        if (method === 'notifications.registerPush') {
          const reply = createDeferred<RpcResponse>()
          registerCalls.push(reply)
          notifyRegister?.()
          return reply.promise
        }
        if (method === 'notifications.unregisterPush') {
          const reply = createDeferred<RpcResponse>()
          unregisterCalls.push({ options, reply })
          return reply.promise
        }
        return Promise.resolve({ id, ok: true, result: {} })
      }
    }

    await pushRegistration.setRemotePushEnabled(true)
    const firstRegister = waitForRegister()
    pushRegistration.attachPushRegistration('host-budget', client)
    await firstRegister

    let settled = false
    const removePromise = pushRegistration.unregisterPushForRemovedHost('host-budget').then(() => {
      settled = true
    })

    // Queue finishes after 1,200ms, leaving 800ms of the 2,000ms budget for unregisterPush.
    await vi.advanceTimersByTimeAsync(1_200)
    registerCalls[0].resolve({ id: 'slow-register', ok: true, result: { registered: true } })
    await flushMicrotasks()

    expect(unregisterCalls).toHaveLength(1)
    expect(unregisterCalls[0].options?.timeoutMs).toBe(800)
    expect(settled).toBe(false)

    await vi.advanceTimersByTimeAsync(799)
    expect(settled).toBe(false)

    await vi.advanceTimersByTimeAsync(1)
    await flushMicrotasks()
    expect(settled).toBe(true)
    await removePromise
  })
})
