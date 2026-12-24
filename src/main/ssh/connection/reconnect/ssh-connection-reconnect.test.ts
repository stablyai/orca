import { afterEach, expect, it, vi } from 'vitest'
import type { SshConnectionStatus } from '../../../../shared/remote-runtime/ssh/ssh-types'
import { SshConnectionReconnector } from './ssh-connection-reconnect'
import { isTransientError } from './ssh-reconnect-error-classification'

afterEach(() => {
  vi.useRealTimers()
})

it.each([
  { code: 'ENOTFOUND', message: 'getaddrinfo ENOTFOUND devbox.example.com' },
  { code: 'ENETDOWN', message: 'connect ENETDOWN 192.0.2.1:22' },
  { code: 'EHOSTDOWN', message: 'connect EHOSTDOWN 192.0.2.1:22' }
])('retries ssh2 $code after wake but fails fast on first connect', async ({ code, message }) => {
  vi.useFakeTimers({ now: 0 })
  const dialError = Object.assign(new Error(message), { code, level: 'client-socket' })
  let status: SshConnectionStatus = 'reconnection-failed'
  let attempts = 0
  const reconnector = new SshConnectionReconnector({
    targetId: 'devbox',
    label: 'devbox',
    isDisposed: () => false,
    status: () => status,
    isAwaitingCredential: () => false,
    claimGeneration: () => 1,
    currentGeneration: () => 1,
    isCurrentAttempt: () => true,
    attemptConnect: async () => {
      attempts += 1
      throw dialError
    },
    closeTransportsForReconnect: () => {},
    setReconnectAttempt: () => {},
    setState: (next) => {
      status = next
    }
  })

  expect(reconnector.retryAfterNetworkReturn(0)).toBe(true)
  await vi.advanceTimersToNextTimerAsync()

  expect(attempts).toBe(2)
  expect(status).toBe('reconnecting')
  expect(isTransientError(dialError)).toBe(false)
})
