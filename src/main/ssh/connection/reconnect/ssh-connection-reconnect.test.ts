import { afterEach, expect, it, vi } from 'vitest'
import type { SshConnectionStatus } from '../../../../shared/remote-runtime/ssh/ssh-types'
import { recoverFailedSsh2Attempt } from '../../authentication/ssh2-credential-fallback'
import {
  createFallbackHost,
  makeAllAuthFailedError,
  makeGssapiOnlyAdvertisedConfig,
  makeResolved
} from '../../authentication/testing/ssh2-credential-fallback.test-fixture'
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

it('keeps a GSSAPI-only host on the retry ladder when its Kerberos probes time out', async () => {
  vi.useFakeTimers()
  let status: SshConnectionStatus = 'reconnection-failed'
  let attempts = 0
  const reconnector = new SshConnectionReconnector({
    targetId: 'cn-dev',
    label: 'cn-dev',
    isDisposed: () => false,
    status: () => status,
    isAwaitingCredential: () => false,
    claimGeneration: () => 1,
    currentGeneration: () => 1,
    isCurrentAttempt: () => true,
    attemptConnect: async () => {
      attempts += 1
      await recoverFailedSsh2Attempt(
        makeAllAuthFailedError(),
        {
          config: makeGssapiOnlyAdvertisedConfig(),
          resolved: makeResolved(),
          effectiveProxy: undefined,
          proactiveGssapiError: new Error('System SSH connection timed out')
        },
        createFallbackHost({
          probeSystemSsh: async () => {
            throw new Error('System SSH connection timed out')
          }
        })
      )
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
})
