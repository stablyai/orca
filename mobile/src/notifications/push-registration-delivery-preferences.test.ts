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

describe('setNotificationDeliveryPreferences', () => {
  beforeEach(() => {
    vi.resetModules()
    storage.clear()
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  it('resolves after local persistence without waiting for a slow host registerPush RPC', async () => {
    const pushRegistration = await import('./push-registration')
    const { loadNotificationDeliveryPreferences } =
      await import('./delivery-policy/notification-delivery-preferences')

    const registerCalls: Array<{ params: unknown; reply: Deferred<RpcResponse> }> = []
    let notifyRegister: (() => void) | null = null
    const waitForRegisterCount = (count: number) =>
      new Promise<void>((resolve) => {
        if (registerCalls.length >= count) {
          resolve()
          return
        }
        notifyRegister = () => {
          if (registerCalls.length >= count) {
            notifyRegister = null
            resolve()
          }
        }
      })
    let nextId = 1

    const client: UnvalidatedRpcRequestPort = {
      sendRequest: (method, params) => {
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
          registerCalls.push({ params, reply })
          notifyRegister?.()
          return reply.promise
        }
        return Promise.resolve({ id, ok: true, result: {} })
      }
    }

    await pushRegistration.setRemotePushEnabled(true)
    const firstRegister = waitForRegisterCount(1)
    const detach = pushRegistration.attachPushRegistration('host-slow', client)
    await firstRegister

    expect(registerCalls).toHaveLength(1)
    registerCalls[0].reply.resolve({ id: 'initial', ok: true, result: { registered: true } })
    await flushMicrotasks()

    const updated = {
      onlyWhenDesktopAway: false,
      onlyWhenAgentNeedsInput: true,
      sound: false,
      suppressWhileViewing: true
    }

    const secondRegister = waitForRegisterCount(2)
    let settled = false
    const savePromise = pushRegistration.setNotificationDeliveryPreferences(updated).then(() => {
      settled = true
    })

    await secondRegister
    await flushMicrotasks()

    // Local save must finish immediately even while the host's registerPush RPC is still stalled.
    expect(settled).toBe(true)
    await savePromise
    expect(await loadNotificationDeliveryPreferences()).toEqual(updated)

    // Background reconciliation must still send the updated filter to the host.
    expect(registerCalls).toHaveLength(2)
    expect(registerCalls[1].params).toEqual({
      platform: 'ios',
      token: 'apns-token-1',
      apnsEnvironment: 'production',
      filter: {
        onlyWhenDesktopAway: false,
        onlyWhenAgentNeedsInput: true,
        sound: false,
        badge: true,
        clearBadgeOnOpen: true
      }
    })

    registerCalls[1].reply.resolve({ id: 'updated', ok: true, result: { registered: true } })
    await flushMicrotasks()
    detach()
  })
})
