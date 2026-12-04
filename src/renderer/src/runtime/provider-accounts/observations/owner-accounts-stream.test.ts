// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { readOwnerAccounts, subscribeOwnerAccounts } from './owner-accounts-stream'

afterEach(() => vi.useRealTimers())

it('shares a real account-stream watcher and closes it after the last subscriber leaves', async () => {
  let onResponse: ((value: unknown) => void) | undefined
  let disconnected = false
  Object.assign(window, {
    api: {
      runtimeEnvironments: {
        subscribe: async (
          _request: unknown,
          handlers: { onResponse: (value: unknown) => void }
        ) => {
          onResponse = handlers.onResponse
          return {
            unsubscribe: () => {
              disconnected = true
            }
          }
        }
      }
    }
  })
  const notifications: string[] = []
  const closeA = subscribeOwnerAccounts('test-owner', () => notifications.push('a'))
  const closeB = subscribeOwnerAccounts('test-owner', () => notifications.push('b'))
  await Promise.resolve()
  onResponse?.({ ok: true, result: { type: 'ready', snapshot: { rateLimits: {} } } })
  expect(readOwnerAccounts('test-owner')?.failure).toBeNull()
  expect(notifications).toEqual(['a', 'b'])
  closeA()
  expect(disconnected).toBe(false)
  closeB()
  expect(disconnected).toBe(true)
  onResponse?.({ ok: true, result: { type: 'snapshot', snapshot: { rateLimits: {} } } })
  expect(readOwnerAccounts('test-owner')).toBeNull()
})

it('reconnects a real owner stream after contact is lost and closes the replacement', async () => {
  vi.useFakeTimers()
  const subscriptions: {
    handlers: { onResponse: (value: unknown) => void; onClose: () => void }
    closed: boolean
  }[] = []
  Object.assign(window, {
    api: {
      runtimeEnvironments: {
        subscribe: async (
          _request: unknown,
          handlers: { onResponse: (value: unknown) => void; onClose: () => void }
        ) => {
          const subscription = { handlers, closed: false }
          subscriptions.push(subscription)
          return {
            unsubscribe: () => {
              subscription.closed = true
            }
          }
        }
      }
    }
  })
  const close = subscribeOwnerAccounts('reconnect-owner', () => {})
  await Promise.resolve()
  subscriptions[0].handlers.onResponse({
    ok: true,
    result: { type: 'ready', snapshot: { rateLimits: {} } }
  })
  subscriptions[0].handlers.onClose()
  expect(readOwnerAccounts('reconnect-owner')?.failure).toBe('unreachable')
  await vi.advanceTimersByTimeAsync(5_000)
  expect(subscriptions).toHaveLength(2)
  expect(subscriptions[0].closed).toBe(true)
  subscriptions[1].handlers.onResponse({
    ok: true,
    result: { type: 'ready', snapshot: { rateLimits: {} } }
  })
  expect(readOwnerAccounts('reconnect-owner')?.failure).toBeNull()
  close()
  expect(subscriptions[1].closed).toBe(true)
  expect(readOwnerAccounts('reconnect-owner')).toBeNull()
})
