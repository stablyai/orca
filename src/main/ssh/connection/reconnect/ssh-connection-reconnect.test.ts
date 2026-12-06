import { afterEach, expect, it, vi } from 'vitest'
import type { SshConnectionStatus } from '../../../../shared/remote-runtime/ssh/ssh-types'
import { SshConnectionReconnector } from './ssh-connection-reconnect'
import { isTransientError } from './ssh-reconnect-error-classification'

afterEach(() => {
  vi.useRealTimers()
})

it('keeps a host that connected before on the retry ladder when ssh2 DNS lookup fails', async () => {
  vi.useFakeTimers()
  // ssh2 surfaces a failed getaddrinfo this way, for example right after wake before DNS is back.
  const dnsError = Object.assign(new Error('getaddrinfo ENOTFOUND devbox.example.com'), {
    code: 'ENOTFOUND'
  })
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
      throw dnsError
    },
    closeTransportsForReconnect: () => {},
    setReconnectAttempt: () => {},
    setState: (next) => {
      status = next
    }
  })

  expect(reconnector.retryAfterNetworkReturn(Date.now())).toBe(true)
  await vi.advanceTimersByTimeAsync(1000)

  expect(attempts).toBe(2)
  expect(status).toBe('reconnecting')
  // A first connect to a mistyped host name still fails fast.
  expect(isTransientError(dnsError)).toBe(false)
})
