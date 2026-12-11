import type { ConnectConfig } from 'ssh2'
import { afterEach, expect, it, vi } from 'vitest'
import type { SshConnectionStatus } from '../../../../shared/remote-runtime/ssh/ssh-types'
import { configurePrivateKeyAuthentication } from '../../authentication/ssh-private-key-authentication'
import { recoverFailedSsh2Attempt } from '../../authentication/ssh2-credential-fallback'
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

it('keeps a GSSAPI-only host on the retry ladder when proactive and reactive GSSAPI probes time out', async () => {
  vi.useFakeTimers()
  let status: SshConnectionStatus = 'reconnection-failed'
  let attempts = 0
  let reactiveProbeCalls = 0
  const requestCredential = vi.fn(async () => 'should-not-prompt')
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
      const config: ConnectConfig = {
        host: 'cn-dev.example.com',
        port: 22,
        username: 'alice',
        agent: '/tmp/agent.sock',
        tryKeyboard: true
      }
      configurePrivateKeyAuthentication(config, [])
      if (typeof config.authHandler !== 'function') {
        throw new Error('Expected config.authHandler to be a function')
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ssh2 calls authHandler(null, ...) first and passes RFC 4252 gssapi-* method names at runtime, wider than @types/ssh2 AuthHandlerMiddleware.
      const authHandler = config.authHandler as unknown as (
        authsLeft: string[] | null,
        partialSuccess: boolean,
        next: (value: unknown) => void
      ) => void
      authHandler(null, false, () => {})
      authHandler(['gssapi-keyex', 'gssapi-with-mic'], false, () => {})
      await recoverFailedSsh2Attempt(
        Object.assign(new Error('All configured authentication methods failed'), {
          level: 'client-authentication'
        }),
        {
          config,
          resolved: {
            hostname: 'cn-dev.example.com',
            port: 22,
            user: 'alice',
            identityFile: [],
            identitiesOnly: false,
            forwardAgent: false,
            gssapiAuthentication: true,
            proxyUseFdpass: false,
            controlMaster: 'no',
            controlPersist: 'no',
            userKnownHostsFiles: [],
            globalKnownHostsFiles: [],
            strictHostKeyChecking: 'ask',
            hashKnownHosts: false,
            updateHostKeys: 'no'
          },
          effectiveProxy: undefined,
          proactiveGssapiAttempted: true,
          proactiveGssapiError: new Error('System SSH connection timed out')
        },
        {
          target: {
            id: 'cn-dev',
            label: 'cn-dev',
            configHost: 'cn-dev',
            host: 'cn-dev.example.com',
            port: 22,
            username: 'alice',
            source: 'ssh-config'
          },
          hasCredentialPrompter: () => true,
          cachedPassphrase: () => null,
          cachedPassword: () => null,
          setCachedPassphrase: () => {},
          setCachedPassword: () => {},
          isKeyboardInteractiveCancelled: () => false,
          isCurrentAttempt: () => true,
          connect: async () => {},
          respawnProxy: () => {},
          killProxyIfCurrent: () => {},
          probeSystemSsh: async () => {
            reactiveProbeCalls += 1
            throw new Error('System SSH connection timed out')
          },
          isPinnedByOrcaHostKeyStore: () => false,
          resetSystemTransportIfCurrent: () => {},
          requestCredential
        }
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
  expect(reactiveProbeCalls).toBe(2)
  expect(requestCredential).not.toHaveBeenCalled()
  expect(status).toBe('reconnecting')
})
