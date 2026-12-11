import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ClientChannel, ConnectConfig } from 'ssh2'
import { utils } from 'ssh2'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import type * as SshGConfigResolutionModule from '../config/ssh-g-config-resolution'
import type { SshResolvedConfig } from '../config/ssh-g-config-resolution'
import type * as SshConnectionSessionChannelsModule from '../connection/channels/ssh-connection-session-channels'
import type * as Ssh2HandshakeModule from './ssh2-handshake'
import {
  isAuthError,
  isGssapiAuthError,
  isGssapiOnlyPermissionDenied,
  isTransientReconnectError
} from '../connection/reconnect/ssh-reconnect-error-classification'
import { describeSshConnectFailure } from '../connection/ssh-connect-failure-next-step'
import { SshConnection } from '../connection/ssh-connection'
import {
  configurePrivateKeyAuthentication,
  didDeferKeyboardInteractive,
  getAdvertisedAuthMethods,
  serverAdvertisesOnlyGssapi
} from './ssh-private-key-authentication'
import {
  recoverFailedSsh2Attempt,
  type Ssh2CredentialFallbackHost
} from './ssh2-credential-fallback'

const { resolveWithSshGMock, spawnTrackedSystemSshChannelMock, runSsh2HandshakeMock } = vi.hoisted(
  () => ({
    resolveWithSshGMock: vi.fn(),
    spawnTrackedSystemSshChannelMock: vi.fn(),
    runSsh2HandshakeMock: vi.fn()
  })
)

vi.mock('../config/ssh-g-config-resolution', async () => {
  const actual = await vi.importActual<typeof SshGConfigResolutionModule>(
    '../config/ssh-g-config-resolution'
  )
  return {
    ...actual,
    resolveWithSshG: resolveWithSshGMock
  }
})

vi.mock('../connection/channels/ssh-connection-session-channels', async () => {
  const actual = await vi.importActual<typeof SshConnectionSessionChannelsModule>(
    '../connection/channels/ssh-connection-session-channels'
  )
  return {
    ...actual,
    spawnTrackedSystemSshChannel: spawnTrackedSystemSshChannelMock
  }
})

vi.mock('./ssh2-handshake', async () => {
  const actual = await vi.importActual<typeof Ssh2HandshakeModule>('./ssh2-handshake')
  return {
    ...actual,
    runSsh2Handshake: runSsh2HandshakeMock
  }
})

const tempDirs: string[] = []

beforeEach(() => {
  resolveWithSshGMock.mockReset()
  spawnTrackedSystemSshChannelMock.mockReset()
  runSsh2HandshakeMock.mockReset()
})

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function makeTarget(overrides: Partial<SshTarget> = {}): SshTarget {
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

function makeResolved(overrides: Partial<SshResolvedConfig> = {}): SshResolvedConfig {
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

function makeAllAuthFailedError(): Error {
  return Object.assign(new Error('All configured authentication methods failed'), {
    level: 'client-authentication'
  })
}

function writeTempKeyFile(name: string, passphrase?: string): { path: string; contents: Buffer } {
  const dir = mkdtempSync(join(tmpdir(), 'orca-ssh-gssapi-'))
  tempDirs.push(dir)
  const keyPath = join(dir, name)
  const pair = passphrase
    ? utils.generateKeyPairSync('ed25519', { passphrase, cipher: 'aes256-ctr', rounds: 1 })
    : utils.generateKeyPairSync('ed25519')
  writeFileSync(keyPath, pair.private, 'utf-8')
  return { path: keyPath, contents: Buffer.from(pair.private, 'utf-8') }
}

function expectError(value: unknown): Error {
  if (!(value instanceof Error)) {
    throw new Error(`Expected Error, received ${String(value)}`)
  }
  return value
}

function invokeAuthHandler(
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

/**
 * Drives config.authHandler like ssh2 against `AuthenticationMethods publickey,password`. ssh2 hides
 * an agent key's partial success: it moves to the next method with the pre-agent method list.
 */
function authenticateAgainstPublickeyPasswordHost(config: ConnectConfig): void {
  let keyAccepted = false
  let authsLeft: string[] | null = null
  let partialSuccess = false
  for (let step = 0; step < 20; step++) {
    const attempt = invokeAuthHandler(config, authsLeft, partialSuccess)
    if (attempt === false || attempt === undefined) {
      throw makeAllAuthFailedError()
    }
    const method =
      typeof attempt === 'string'
        ? attempt
        : typeof attempt === 'object' && attempt !== null && 'type' in attempt
          ? attempt.type
          : undefined
    if (method === 'agent') {
      keyAccepted = true
      continue
    }
    if (method === 'publickey' && !keyAccepted) {
      keyAccepted = true
      authsLeft = ['password']
      partialSuccess = true
      continue
    }
    if (method === 'password' && keyAccepted) {
      return
    }
    authsLeft = keyAccepted ? ['password'] : ['publickey']
    partialSuccess = false
  }
  throw new Error('auth handler did not terminate')
}

function createFallbackHost(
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

function createFakeProbeChannel(stderrOutput: string, exitCode: number): ClientChannel {
  const channel = Object.assign(new EventEmitter(), {
    stderr: new EventEmitter(),
    close: vi.fn()
  })
  queueMicrotask(() => {
    if (stderrOutput) {
      channel.stderr.emit('data', Buffer.from(stderrOutput, 'utf-8'))
    }
    channel.emit('close', exitCode)
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: waitForSystemSshProbe only uses channel/stderr EventEmitter methods and channel.close().
  return channel as unknown as ClientChannel
}

describe('SSH GSSAPI and advertised-method authentication fallback', () => {
  it('never prompts for password or passphrase on a GSSAPI-only host even when an encrypted key exists', async () => {
    const encryptedKey = writeTempKeyFile('id_ed25519', 'key-secret')
    const config: ConnectConfig = {
      host: 'cn-dev.example.com',
      port: 22,
      username: 'alice',
      agent: '/tmp/agent.sock',
      tryKeyboard: true
    }
    configurePrivateKeyAuthentication(config, [encryptedKey], encryptedKey.path)

    // First step tries none; after USERAUTH_FAILURE lists only GSSAPI methods, remaining methods are pruned.
    expect(invokeAuthHandler(config, null, false)).toEqual({ type: 'none', username: 'alice' })
    expect(invokeAuthHandler(config, ['gssapi-keyex', 'gssapi-with-mic'], false)).toBe(false)
    expect(getAdvertisedAuthMethods(config)).toEqual(['gssapi-keyex', 'gssapi-with-mic'])
    expect(serverAdvertisesOnlyGssapi(config)).toBe(true)

    const requestCredential = vi.fn(async () => 'should-not-be-asked')
    const connect = vi.fn(async () => undefined)
    const host = createFallbackHost({
      requestCredential,
      connect
    })

    let thrown: unknown
    try {
      await recoverFailedSsh2Attempt(
        makeAllAuthFailedError(),
        {
          config,
          resolved: makeResolved({
            gssapiAuthentication: false,
            identityFile: [encryptedKey.path]
          }),
          effectiveProxy: undefined
        },
        host
      )
    } catch (err) {
      thrown = err
    }

    const err = expectError(thrown)
    expect(isGssapiAuthError(err)).toBe(true)
    expect(isAuthError(err)).toBe(true)
    expect(describeSshConnectFailure(err)).toContain('GSSAPIAuthentication yes')
    expect(requestCredential).not.toHaveBeenCalled()
    expect(connect).not.toHaveBeenCalled()
  })

  it('stops immediately on proactive GSSAPI-only Permission denied without falling through to ssh2', async () => {
    resolveWithSshGMock.mockResolvedValue(makeResolved({ gssapiAuthentication: true }))
    spawnTrackedSystemSshChannelMock.mockImplementation(() =>
      createFakeProbeChannel(
        'alice@cn-dev.example.com: Permission denied (gssapi-keyex,gssapi-with-mic).\n',
        255
      )
    )
    const onCredentialRequest = vi.fn(async () => 'never-used')
    const onStateChange = vi.fn()
    const connection = new SshConnection(makeTarget(), {
      onStateChange,
      onCredentialRequest
    })

    let thrown: unknown
    try {
      await connection.connect()
    } catch (err) {
      thrown = err
    }

    const err = expectError(thrown)
    expect(isGssapiOnlyPermissionDenied(err)).toBe(true)
    expect(isGssapiAuthError(err)).toBe(true)
    expect(isAuthError(err)).toBe(true)
    const guidance = describeSshConnectFailure(err)
    expect(guidance).toContain('kinit')
    expect(guidance).not.toContain('GSSAPIAuthentication yes')
    expect(connection.getState().status).toBe('auth-failed')
    expect(connection.usesSystemSshTransport()).toBe(false)
    expect(runSsh2HandshakeMock).not.toHaveBeenCalled()
    expect(onCredentialRequest).not.toHaveBeenCalled()
  })

  it('propagates a transient proactive GSSAPI error without re-probing when ssh2 proves the host is GSSAPI-only', async () => {
    const config: ConnectConfig = {
      host: 'cn-dev.example.com',
      port: 22,
      username: 'alice',
      agent: '/tmp/agent.sock',
      tryKeyboard: true
    }
    configurePrivateKeyAuthentication(config, [])
    expect(invokeAuthHandler(config, null, false)).toEqual({ type: 'none', username: 'alice' })
    expect(invokeAuthHandler(config, ['gssapi-keyex', 'gssapi-with-mic'], false)).toBe(false)

    const transientProactiveErr = new Error('System SSH connection timed out')
    const probeSystemSsh = vi.fn(async () => undefined)
    const requestCredential = vi.fn(async () => 'should-not-be-asked')
    const connect = vi.fn(async () => undefined)
    let thrown: unknown
    try {
      await recoverFailedSsh2Attempt(
        makeAllAuthFailedError(),
        {
          config,
          resolved: makeResolved({ gssapiAuthentication: true }),
          effectiveProxy: undefined,
          proactiveGssapiAttempted: true,
          proactiveGssapiError: transientProactiveErr
        },
        createFallbackHost({ probeSystemSsh, requestCredential, connect })
      )
    } catch (err) {
      thrown = err
    }
    // Reconnect backoff owns the retry; the next attempt re-runs the proactive probe.
    const err = expectError(thrown)
    expect(err).toBe(transientProactiveErr)
    expect(isTransientReconnectError(err)).toBe(true)
    expect(isAuthError(err)).toBe(false)
    expect(probeSystemSsh).not.toHaveBeenCalled()
    expect(connect).not.toHaveBeenCalled()
    expect(requestCredential).not.toHaveBeenCalled()
  })

  it('keeps pubkey/password fallback under Host * GSSAPIAuthentication yes without a duplicate GSSAPI probe', async () => {
    const keyFile = writeTempKeyFile('id_ed25519')
    const resolved = makeResolved({
      gssapiAuthentication: true,
      identityFile: [keyFile.path]
    })
    const proactiveErr = new Error(
      'System SSH probe failed (exit 255). stderr: If you see Permission denied (gssapi-with-mic). run kinit.\nalice@cn-dev.example.com: Permission denied (publickey,password).'
    )
    expect(isGssapiOnlyPermissionDenied(proactiveErr)).toBe(false)
    expect(
      isGssapiOnlyPermissionDenied(new Error('Permission denied (publickey,gssapi-with-mic).'))
    ).toBe(false)
    expect(
      isGssapiOnlyPermissionDenied(
        new Error(
          'System SSH probe failed (exit 255). stderr: If you see Permission denied (gssapi-with-mic). run kinit.'
        )
      )
    ).toBe(false)

    const config: ConnectConfig = {
      host: 'cn-dev.example.com',
      port: 22,
      username: 'alice',
      agent: '/tmp/agent.sock',
      tryKeyboard: true
    }
    configurePrivateKeyAuthentication(config, [])
    expect(invokeAuthHandler(config, null, false)).toEqual({ type: 'none', username: 'alice' })
    expect(invokeAuthHandler(config, ['publickey', 'password'], false)).toMatchObject({
      type: 'agent'
    })

    const probeSystemSsh = vi.fn(async () => undefined)
    const requestCredential = vi.fn(async (kind) => (kind === 'password' ? 'user-pw' : null))
    const attemptedConfigs: ConnectConfig[] = []
    const connect = vi.fn(async (retryConfig: ConnectConfig) => {
      attemptedConfigs.push({ ...retryConfig })
      if (!retryConfig.password) {
        expect(invokeAuthHandler(retryConfig, null, false)).toEqual({
          type: 'none',
          username: 'alice'
        })
        expect(invokeAuthHandler(retryConfig, ['publickey', 'password'], false)).toMatchObject({
          type: 'publickey'
        })
        throw makeAllAuthFailedError()
      }
    })

    await recoverFailedSsh2Attempt(
      makeAllAuthFailedError(),
      {
        config,
        resolved,
        effectiveProxy: undefined,
        proactiveGssapiAttempted: true,
        proactiveGssapiError: proactiveErr
      },
      createFallbackHost({
        target: makeTarget({ gssapiAuthentication: undefined }),
        probeSystemSsh,
        requestCredential,
        connect
      })
    )

    expect(probeSystemSsh).not.toHaveBeenCalled()
    expect(attemptedConfigs).toHaveLength(2)
    expect(attemptedConfigs[0].privateKey).toEqual(keyFile.contents)
    expect(attemptedConfigs[0].agent).toBeUndefined()
    expect(requestCredential).toHaveBeenCalledTimes(1)
    expect(requestCredential).toHaveBeenCalledWith('password', 'cn-dev.example.com')
    expect(attemptedConfigs[1].password).toBe('user-pw')
  })

  it('connects a publickey,password host after one password prompt when the agent key is also on disk', async () => {
    const keyFile = writeTempKeyFile('id_ed25519')
    const resolved = makeResolved({ gssapiAuthentication: false, identityFile: [keyFile.path] })
    const makeAgentConfig = (password?: string): ConnectConfig => {
      const config: ConnectConfig = {
        host: 'two-factor.example.com',
        port: 22,
        username: 'alice',
        agent: '/tmp/agent.sock',
        tryKeyboard: true,
        ...(password ? { password } : {})
      }
      configurePrivateKeyAuthentication(config, [])
      return config
    }

    // First connect: agent stage succeeds silently, nothing answers the password stage.
    const config = makeAgentConfig()
    expect(() => authenticateAgainstPublickeyPasswordHost(config)).toThrow(
      'All configured authentication methods failed'
    )
    const requestCredential = vi.fn(async (kind: string) =>
      kind === 'password' ? 'user-pw' : null
    )
    const connect = vi.fn(async (retryConfig: ConnectConfig) => {
      authenticateAgainstPublickeyPasswordHost(retryConfig)
    })
    await recoverFailedSsh2Attempt(
      makeAllAuthFailedError(),
      { config, resolved, effectiveProxy: undefined },
      createFallbackHost({ requestCredential, connect })
    )
    expect(requestCredential).toHaveBeenCalledTimes(1)
    expect(requestCredential).toHaveBeenCalledWith('password', 'two-factor.example.com')
    expect(connect.mock.calls.at(-1)?.[0].password).toBe('user-pw')

    // Reconnect with the cached password connects without prompting again.
    const reconnectConfig = makeAgentConfig('user-pw')
    const reconnectHost = createFallbackHost({ requestCredential, connect })
    reconnectHost.setCachedPassword('user-pw')
    let reconnectErr: unknown
    try {
      authenticateAgainstPublickeyPasswordHost(reconnectConfig)
    } catch (err) {
      reconnectErr = err
    }
    if (reconnectErr) {
      await recoverFailedSsh2Attempt(
        reconnectErr,
        { config: reconnectConfig, resolved, effectiveProxy: undefined },
        reconnectHost
      )
    }
    expect(requestCredential).toHaveBeenCalledTimes(1)
  })

  it('does not prompt for password on a publickey-only host', async () => {
    const encryptedKey = writeTempKeyFile('id_ed25519', 'key-secret')

    // Case 1: agent-only config with no local key file switches credentialRetryConfig to keyConfig.
    const configNoKey: ConnectConfig = {
      host: 'pubkey-only.example.com',
      port: 22,
      username: 'alice',
      agent: '/tmp/agent.sock',
      tryKeyboard: true
    }
    configurePrivateKeyAuthentication(configNoKey, [])
    expect(invokeAuthHandler(configNoKey, null, false)).toEqual({ type: 'none', username: 'alice' })
    expect(invokeAuthHandler(configNoKey, ['publickey'], false)).toMatchObject({ type: 'agent' })

    const requestNoKey = vi.fn(async () => 'should-not-prompt')
    await expect(
      recoverFailedSsh2Attempt(
        makeAllAuthFailedError(),
        {
          config: configNoKey,
          resolved: makeResolved({ gssapiAuthentication: false, identityFile: [] }),
          effectiveProxy: undefined
        },
        createFallbackHost({ requestCredential: requestNoKey })
      )
    ).rejects.toThrow('All configured authentication methods failed')
    expect(requestNoKey).not.toHaveBeenCalled()

    // Case 2: encrypted key prompts for passphrase, and if declined does not fall through to password.
    const configWithEncryptedKey: ConnectConfig = {
      host: 'pubkey-only.example.com',
      port: 22,
      username: 'alice',
      agent: '/tmp/agent.sock',
      tryKeyboard: true
    }
    configurePrivateKeyAuthentication(configWithEncryptedKey, [])
    invokeAuthHandler(configWithEncryptedKey, null, false)
    invokeAuthHandler(configWithEncryptedKey, ['publickey'], false)

    const promptedKinds: string[] = []
    const requestDeclinedPassphrase = vi.fn(async (kind: string) => {
      promptedKinds.push(kind)
      return null
    })
    await expect(
      recoverFailedSsh2Attempt(
        makeAllAuthFailedError(),
        {
          config: configWithEncryptedKey,
          resolved: makeResolved({
            gssapiAuthentication: false,
            identityFile: [encryptedKey.path]
          }),
          effectiveProxy: undefined
        },
        createFallbackHost({
          requestCredential: requestDeclinedPassphrase,
          connect: vi.fn(async () => {
            throw new Error('Encrypted private key detected, but no passphrase given')
          })
        })
      )
    ).rejects.toThrow('Encrypted private key detected')
    expect(promptedKinds).toEqual(['passphrase'])
  })

  it('prompts for password on a publickey,keyboard-interactive host after agent keys exhaust MaxAuthTries', async () => {
    const config: ConnectConfig = {
      host: 'pam.example.com',
      port: 22,
      username: 'alice',
      agent: '/tmp/agent.sock',
      tryKeyboard: true
    }
    configurePrivateKeyAuthentication(config, [])
    expect(invokeAuthHandler(config, null, false)).toEqual({ type: 'none', username: 'alice' })
    expect(invokeAuthHandler(config, ['publickey', 'keyboard-interactive'], false)).toMatchObject({
      type: 'agent'
    })

    const requestCredential = vi.fn(async (kind: string) =>
      kind === 'password' ? 'user-pw' : null
    )
    const attemptedConfigs: ConnectConfig[] = []
    const connect = vi.fn(async (retryConfig: ConnectConfig) => {
      attemptedConfigs.push({ ...retryConfig })
      expect(invokeAuthHandler(retryConfig, null, false)).toEqual({
        type: 'none',
        username: 'alice'
      })
      // The unadvertised password method is pruned; the host's Password: challenge carries it instead.
      expect(invokeAuthHandler(retryConfig, ['publickey', 'keyboard-interactive'], false)).toBe(
        'keyboard-interactive'
      )
    })

    await recoverFailedSsh2Attempt(
      new Error('Received disconnect: Too many authentication failures'),
      {
        config,
        resolved: makeResolved({ gssapiAuthentication: false, identityFile: [] }),
        effectiveProxy: undefined
      },
      createFallbackHost({ requestCredential, connect })
    )

    expect(requestCredential).toHaveBeenCalledTimes(1)
    expect(requestCredential).toHaveBeenCalledWith('password', 'pam.example.com')
    expect(attemptedConfigs).toHaveLength(1)
    expect(attemptedConfigs[0].agent).toBeUndefined()
    expect(attemptedConfigs[0].password).toBe('user-pw')
  })

  it('prunes unadvertised methods while preserving multi-stage partialSuccess MFA, agent second-factor MFA, and keyboard-interactive deferral', () => {
    // Multi-stage keyboard-interactive,keyboard-interactive MFA prunes unadvertised agent auth and still restarts on partialSuccess.
    const mfaConfig: ConnectConfig = {
      host: 'mfa.example.com',
      port: 22,
      username: 'alice',
      agent: '/tmp/agent.sock',
      tryKeyboard: true
    }
    configurePrivateKeyAuthentication(mfaConfig, [])
    expect(invokeAuthHandler(mfaConfig, null, false)).toEqual({ type: 'none', username: 'alice' })
    expect(invokeAuthHandler(mfaConfig, ['keyboard-interactive'], false)).toBe(
      'keyboard-interactive'
    )
    expect(invokeAuthHandler(mfaConfig, ['keyboard-interactive'], true)).toBe(
      'keyboard-interactive'
    )
    expect(invokeAuthHandler(mfaConfig, ['keyboard-interactive'], false)).toBe(false)

    // Agent-first MFA keeps a cached password and keyboard-interactive after agent auth when ssh2 hides partialSuccess.
    const agentMfaConfig: ConnectConfig = {
      host: 'agent-mfa.example.com',
      port: 22,
      username: 'alice',
      password: 'cached-password',
      agent: '/tmp/agent.sock',
      tryKeyboard: true
    }
    configurePrivateKeyAuthentication(agentMfaConfig, [])
    expect(invokeAuthHandler(agentMfaConfig, null, false)).toEqual({
      type: 'none',
      username: 'alice'
    })
    expect(invokeAuthHandler(agentMfaConfig, ['publickey'], false)).toMatchObject({
      type: 'agent'
    })
    expect(invokeAuthHandler(agentMfaConfig, ['publickey'], false)).toEqual({
      type: 'password',
      username: 'alice',
      password: 'cached-password'
    })
    expect(invokeAuthHandler(agentMfaConfig, ['publickey'], false)).toBe('keyboard-interactive')

    // Deferring first-factor keyboard-interactive still holds back the challenge for a deferred key.
    const deferredConfig: ConnectConfig = {
      host: 'defer.example.com',
      port: 22,
      username: 'alice',
      agent: '/tmp/agent.sock',
      tryKeyboard: true
    }
    configurePrivateKeyAuthentication(deferredConfig, [], undefined, {
      deferKeyboardInteractive: () => true
    })
    expect(invokeAuthHandler(deferredConfig, null, false)).toEqual({
      type: 'none',
      username: 'alice'
    })
    expect(
      invokeAuthHandler(deferredConfig, ['publickey', 'keyboard-interactive'], false)
    ).toMatchObject({
      type: 'agent'
    })
    expect(invokeAuthHandler(deferredConfig, ['publickey', 'keyboard-interactive'], false)).toBe(
      false
    )
    expect(didDeferKeyboardInteractive(deferredConfig)).toBe(true)
  })
})
