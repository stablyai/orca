import type { ConnectConfig } from 'ssh2'
import { vi } from 'vitest'
import type { SshTarget } from '../../../../shared/remote-runtime/ssh/ssh-types'
import type { SshResolvedConfig } from '../../config/ssh-g-config-resolution'
import { configurePrivateKeyAuthentication } from '../ssh-private-key-authentication'
import type { Ssh2CredentialFallbackHost } from '../ssh2-credential-fallback'

export function makeTarget(overrides: Partial<SshTarget> = {}): SshTarget {
  return {
    id: 'ssh-gssapi-1',
    label: 'cn-dev',
    configHost: 'cn-dev',
    host: 'cn-dev.example.com',
    port: 22,
    username: 'alice',
    source: 'ssh-config',
    ...overrides
  }
}

export function makeResolved(overrides: Partial<SshResolvedConfig> = {}): SshResolvedConfig {
  return {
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
    updateHostKeys: 'no',
    ...overrides
  }
}

export function makeAllAuthFailedError(): Error {
  return Object.assign(new Error('All configured authentication methods failed'), {
    level: 'client-authentication'
  })
}

export function invokeAuthHandler(
  config: ConnectConfig,
  authsLeft: string[] | null,
  partialSuccess: boolean
): unknown {
  if (typeof config.authHandler !== 'function') {
    throw new Error('Expected config.authHandler to be a function')
  }
  let nextAuth: unknown
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ssh2 calls authHandler(null, ...) first and passes RFC 4252 gssapi-* method names at runtime, wider than @types/ssh2 AuthHandlerMiddleware.
  const handler = config.authHandler as unknown as (
    methodsLeft: string[] | null,
    partial: boolean,
    next: (value: unknown) => void
  ) => void
  handler(authsLeft, partialSuccess, (value) => {
    nextAuth = value
  })
  return nextAuth
}

export function createFallbackHost(
  overrides: Partial<Ssh2CredentialFallbackHost> = {}
): Ssh2CredentialFallbackHost {
  let cachedPassphrase: string | null = null
  let cachedPassword: string | null = null
  return {
    target: makeTarget(),
    hasCredentialPrompter: () => true,
    cachedPassphrase: () => cachedPassphrase,
    cachedPassword: () => cachedPassword,
    setCachedPassphrase: (value) => {
      cachedPassphrase = value
    },
    setCachedPassword: (value) => {
      cachedPassword = value
    },
    isKeyboardInteractiveCancelled: () => false,
    isCurrentAttempt: () => true,
    connect: vi.fn(async () => {
      throw makeAllAuthFailedError()
    }),
    respawnProxy: vi.fn(),
    killProxyIfCurrent: vi.fn(),
    probeSystemSsh: vi.fn(async () => {
      throw new Error('unexpected probeSystemSsh')
    }),
    isPinnedByOrcaHostKeyStore: () => false,
    resetSystemTransportIfCurrent: vi.fn(),
    requestCredential: vi.fn(async () => null),
    ...overrides
  }
}

/** An agent config whose handler has seen the host advertise only GSSAPI methods. */
export function makeGssapiOnlyAdvertisedConfig(): ConnectConfig {
  const config: ConnectConfig = {
    host: 'cn-dev.example.com',
    port: 22,
    username: 'alice',
    agent: '/tmp/agent.sock',
    tryKeyboard: true
  }
  configurePrivateKeyAuthentication(config, [])
  invokeAuthHandler(config, null, false)
  invokeAuthHandler(config, ['gssapi-keyex', 'gssapi-with-mic'], false)
  return config
}
