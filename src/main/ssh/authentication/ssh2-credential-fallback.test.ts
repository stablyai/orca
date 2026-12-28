import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server as AgentServer } from 'node:net'
import { join } from 'node:path'
import {
  AgentProtocol,
  Client,
  Server,
  utils,
  type AuthenticationType,
  type ConnectConfig,
  type KeyboardAuthContext,
  type ParsedKey,
  type Prompt
} from 'ssh2'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SshTarget } from '#shared/remote-runtime/ssh/ssh-types'
import type { SshCredentialKind } from '../connection/ssh-connection-callbacks'
import { buildConnectConfig } from '../connection/ssh-connect-config'
import { parseSshGOutput, type SshResolvedConfig } from '../config/ssh-g-config-resolution'
import { HostKeyVerificationError } from '../host-keys/ssh-host-key-decision'
import type { SkippedIdentityFiles } from './ssh-auth-resolution'
import {
  recoverFailedSsh2Attempt,
  type Ssh2CredentialFallbackHost
} from './ssh2-credential-fallback'

const fakeHome = await vi.hoisted(async () => {
  const fs = await import('node:fs')
  const path = await import('node:path')
  const os = await import('node:os')
  return fs.mkdtempSync(path.join(os.tmpdir(), 'orca-ssh-fallback-home-'))
})
vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  homedir: () => fakeHome
}))

const REMOTE_PASSWORD = 'remote-password'
const OTP_CODE = '654321'
// ECDSA: ssh2 writes an unreadable ed25519 key whenever its public half starts with a zero byte.
const encryptedKey = utils.generateKeyPairSync('ecdsa', {
  bits: 256,
  passphrase: 'key-passphrase',
  cipher: 'aes256-ctr',
  rounds: 1
}).private
const unencryptedKey = utils.generateKeyPairSync('ecdsa', { bits: 256 }).private
const defaultUnencryptedKey = utils.generateKeyPairSync('ecdsa', { bits: 256 }).private

function parsedPublicKeyBlob(privateKey: string, passphrase?: string): Buffer {
  const parsed = utils.parseKey(privateKey, passphrase)
  if (parsed instanceof Error) {
    throw parsed
  }
  return (Array.isArray(parsed) ? parsed[0] : parsed).getPublicSSH()
}

const encryptedKeyPubBlob = parsedPublicKeyBlob(encryptedKey, 'key-passphrase')
const unencryptedKeyPubBlob = parsedPublicKeyBlob(unencryptedKey)
const defaultUnencryptedKeyPubBlob = parsedPublicKeyBlob(defaultUnencryptedKey)

let server: Server
let port: number
let listedMethods: AuthenticationType[]
let receivedMethods: AuthenticationType[]
let receivedPublicKeys: Buffer[]
let acceptedPublicKey: Buffer | null
let partialSuccessPublicKey: { key: Buffer; nextMethods: AuthenticationType[] } | null
let onKeyboardAuth: ((ctx: KeyboardAuthContext) => void) | null
let agentKeyNeedsChallenge: boolean

beforeEach(() => {
  listedMethods = ['publickey', 'password']
  receivedMethods = []
  receivedPublicKeys = []
  acceptedPublicKey = null
  partialSuccessPublicKey = null
  onKeyboardAuth = null
  agentKeyNeedsChallenge = false
})

beforeAll(async () => {
  mkdirSync(join(fakeHome, '.ssh'))
  writeFileSync(join(fakeHome, '.ssh', 'id_ecdsa'), encryptedKey, { mode: 0o600 })
  writeFileSync(join(fakeHome, 'work_key'), encryptedKey, { mode: 0o600 })
  writeFileSync(join(fakeHome, 'plain_key'), unencryptedKey, { mode: 0o600 })
  // Like the reported host: neither key is authorized, the account password is.
  server = new Server(
    { hostKeys: [utils.generateKeyPairSync('ecdsa', { bits: 256 }).private] },
    (client) => {
      let factor1Passed = false
      client.on('authentication', (ctx) => {
        receivedMethods.push(ctx.method)
        if (ctx.method === 'publickey') {
          if (!ctx.signature) {
            receivedPublicKeys.push(ctx.key.data)
          }
          if (acceptedPublicKey && ctx.key.data.equals(acceptedPublicKey)) {
            ctx.accept()
            return
          }
          if (partialSuccessPublicKey && ctx.key.data.equals(partialSuccessPublicKey.key)) {
            if (ctx.signature) {
              factor1Passed = true
              ctx.reject(partialSuccessPublicKey.nextMethods, true)
            } else {
              ctx.accept()
            }
            return
          }
          if (agentKeyNeedsChallenge) {
            if (ctx.signature) {
              ctx.reject(['keyboard-interactive'], true)
            } else {
              ctx.accept()
            }
            return
          }
        }
        if (ctx.method === 'keyboard-interactive' && onKeyboardAuth) {
          onKeyboardAuth(ctx)
          return
        }
        if (
          ctx.method === 'password' &&
          ctx.password === REMOTE_PASSWORD &&
          (!partialSuccessPublicKey || factor1Passed)
        ) {
          ctx.accept()
          return
        }
        ctx.reject(
          factor1Passed && partialSuccessPublicKey
            ? partialSuccessPublicKey.nextMethods
            : listedMethods
        )
      })
      client.on('ready', () => client.end())
      client.on('error', () => {})
    }
  )
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  port = typeof address === 'object' && address ? address.port : 0
})

afterAll(() => {
  server.close()
  rmSync(fakeHome, { recursive: true, force: true })
})

function ssh2Connect(
  config: ConnectConfig,
  onKeyboardInteractive?: (prompts: Prompt[]) => string[]
): Promise<void> {
  return new Promise((resolve, reject) => {
    const client = new Client()
    if (onKeyboardInteractive) {
      client.on('keyboard-interactive', (_name, _instructions, _lang, prompts, finish) => {
        finish(onKeyboardInteractive(prompts))
      })
    }
    client.on('ready', () => {
      client.end()
      resolve()
    })
    client.on('error', (error) => {
      client.destroy()
      reject(error)
    })
    try {
      client.connect(config)
    } catch (error) {
      reject(error)
    }
  })
}

type FallbackScenario = {
  resolved?: SshResolvedConfig | null
  answers?: Partial<Record<SshCredentialKind, string | null>>
  cachedPassphrase?: string
  cachedPassword?: string
  skippedIdentityFiles?: SkippedIdentityFiles
  gssapiProbeError?: Error
  onKeyboardInteractive?: (prompts: Prompt[]) => string[]
  host?: Partial<Ssh2CredentialFallbackHost>
}

async function connectWithPrompts(
  target: SshTarget,
  scenario: FallbackScenario,
  prompts: SshCredentialKind[] = []
): Promise<{ prompts: SshCredentialKind[]; accepted: ConnectConfig[]; passphrase: string | null }> {
  const accepted: ConnectConfig[] = []
  let passphrase: string | null = scenario.cachedPassphrase ?? null
  let password = scenario.cachedPassword ?? null
  const resolved = scenario.resolved ?? null
  const connect = async (config: ConnectConfig): Promise<void> => {
    await ssh2Connect(config, scenario.onKeyboardInteractive)
    accepted.push(config)
  }
  const config = buildConnectConfig(target, resolved)
  if (password) {
    config.password = password
  }
  await connect(config).catch((err: unknown) =>
    recoverFailedSsh2Attempt(
      err,
      {
        config,
        resolved,
        effectiveProxy: undefined,
        skippedIdentityFiles: scenario.skippedIdentityFiles,
        gssapiProbeError: scenario.gssapiProbeError
      },
      {
        target,
        hasCredentialPrompter: () => true,
        cachedPassphrase: () => passphrase,
        cachedPassword: () => password,
        setCachedPassphrase: (value) => {
          passphrase = value
        },
        setCachedPassword: (value) => {
          password = value
        },
        markCachedPasswordRefused: () => {},
        isKeyboardInteractiveCancelled: () => false,
        isCurrentAttempt: () => true,
        connect,
        respawnProxy: () => {},
        killProxyIfCurrent: () => {},
        probeSystemSsh: () => Promise.reject(new Error('no system ssh')),
        isPinnedByOrcaHostKeyStore: () => false,
        resetSystemTransportIfCurrent: () => {},
        requestCredential: async (kind) => {
          prompts.push(kind)
          return scenario.answers?.[kind] ?? null
        },
        ...scenario.host
      }
    )
  )
  return { prompts, accepted, passphrase }
}

describe('recoverFailedSsh2Attempt with a passphrase-protected key', () => {
  const baseTarget: SshTarget = {
    id: 'target',
    label: 'host',
    host: '127.0.0.1',
    port: 0,
    username: 'dev'
  }
  const withAgent = {
    identityAgent:
      process.platform === 'win32'
        ? `\\\\.\\pipe\\orca-missing-agent-${process.pid}`
        : join(fakeHome, 'missing-agent.sock')
  }
  const noAgent = { identityAgent: 'none' }
  const configuredKey = { ...noAgent, identityFile: join(fakeHome, 'work_key') }

  it.each([
    ['cancelled, no agent', noAgent, null, /no passphrase given/],
    ['wrong, no agent', configuredKey, 'wrong', /bad passphrase/],
    ['wrong, after agent', withAgent, 'wrong', /bad passphrase/],
    ['right but refused', noAgent, 'key-passphrase', /All configured authentication methods failed/]
  ])(
    'never asks a key-only host for a password when the passphrase is %s',
    async (_name, auth, answer, expectedError) => {
      listedMethods = ['publickey']
      const prompts: SshCredentialKind[] = []
      const answers = { passphrase: answer, password: 'key-passphrase' }
      await expect(
        connectWithPrompts({ ...baseTarget, ...auth, port }, { answers }, prompts)
      ).rejects.toThrow(expectedError)
      expect(prompts).toEqual(['passphrase'])
      expect(receivedMethods).toContain('none')
      expect(receivedMethods).not.toContain('password')
    }
  )

  it.each([
    ['timed out, after agent', withAgent, 'System SSH connection timed out'],
    ['timed out, no agent', noAgent, 'System SSH connection timed out'],
    [
      'was refused, no agent',
      noAgent,
      'System SSH probe failed (exit 255). stderr: dev@host: Permission denied (gssapi-keyex,gssapi-with-mic).'
    ]
  ])(
    'asks a Kerberos-only host for nothing when the probe %s',
    async (_name, auth, probeMessage) => {
      // @ts-expect-error ssh2's types leave out the GSSAPI methods a host can list.
      listedMethods = ['gssapi-keyex', 'gssapi-with-mic']
      const gssapiProbeError = new Error(probeMessage)
      const prompts: SshCredentialKind[] = []
      const answers = { passphrase: 'key-passphrase', password: REMOTE_PASSWORD }
      await expect(
        connectWithPrompts({ ...baseTarget, ...auth, port }, { answers, gssapiProbeError }, prompts)
      ).rejects.toBe(gssapiProbeError)
      expect(prompts).toEqual([])
      expect(receivedMethods).not.toContain('password')
    }
  )

  it('signs in as usual, with no credential sent early, when listing the methods is inconclusive', async () => {
    const blocked = Object.assign(new Error('connect EHOSTUNREACH'), { code: 'EHOSTUNREACH' })
    const answers = { passphrase: 'key-passphrase', password: REMOTE_PASSWORD }
    const probeSystemSsh = vi.fn(async () => {})
    let sentWhileListing: AuthenticationType[] | undefined
    const connect = async (config: ConnectConfig): Promise<void> => {
      if (sentWhileListing) {
        return ssh2Connect(config)
      }
      await ssh2Connect(config).catch(() => {})
      sentWhileListing = [...receivedMethods]
      throw blocked
    }
    const { prompts } = await connectWithPrompts(
      { ...baseTarget, ...noAgent, port },
      {
        answers,
        gssapiProbeError: new Error('System SSH connection timed out'),
        host: { connect, probeSystemSsh }
      }
    )
    expect(sentWhileListing).toEqual(['none'])
    expect(prompts).toEqual(['passphrase', 'password'])
    expect(probeSystemSsh).not.toHaveBeenCalled()
  })

  it('never asks for a password once the passphrase retry is denied, cancelled or superseded', async () => {
    const target = { ...baseTarget, ...noAgent, port }
    const answers = { passphrase: 'key-passphrase', password: REMOTE_PASSWORD }
    const prompts: SshCredentialKind[] = []
    // Reason text that reads like a passphrase failure must not outrank the denial.
    const denied = new HostKeyVerificationError('Host key changed for passphrase-host', 'mismatch')
    await expect(
      connectWithPrompts(
        target,
        { answers, host: { connect: () => Promise.reject(denied) } },
        prompts
      )
    ).rejects.toBe(denied)
    await expect(
      connectWithPrompts(
        target,
        { answers, host: { isKeyboardInteractiveCancelled: () => prompts.length > 1 } },
        prompts
      )
    ).rejects.toThrow(/All configured authentication methods failed/)
    await expect(
      connectWithPrompts(
        target,
        { answers, host: { isCurrentAttempt: () => prompts.length < 3 } },
        prompts
      )
    ).rejects.toThrow(/cancelled/)
    expect(prompts).toEqual(['passphrase', 'passphrase', 'passphrase'])
  })

  it('asks a challenge-then-key host for its challenge once when the SSH agent is unavailable', async () => {
    listedMethods = ['keyboard-interactive']
    const challenges: string[] = []
    onKeyboardAuth = (ctx) => {
      ctx.prompt([{ prompt: 'Verification code: ', echo: false }], () =>
        ctx.reject(['publickey'], true)
      )
    }
    const prompts: SshCredentialKind[] = []
    await expect(
      connectWithPrompts(
        { ...baseTarget, ...withAgent, identityFileNone: true, port },
        {
          answers: { password: REMOTE_PASSWORD },
          onKeyboardInteractive: (kbiPrompts) => {
            challenges.push(...kbiPrompts.map((p) => p.prompt))
            return [OTP_CODE]
          }
        },
        prompts
      )
    ).rejects.toThrow(/Failed to connect to agent/)
    expect(challenges).toEqual(['Verification code: '])
    expect(prompts).toEqual([])
  })

  it('runs keyboard-interactive after an explicit unencrypted key and unavailable SSH agent both fail', async () => {
    listedMethods = ['publickey', 'keyboard-interactive']
    const challenges: string[] = []
    onKeyboardAuth = (ctx) => {
      ctx.prompt([{ prompt: 'Verification code: ', echo: false }], (answers) => {
        if (answers[0] === OTP_CODE) {
          ctx.accept()
        } else {
          ctx.reject(listedMethods)
        }
      })
    }
    const prompts: SshCredentialKind[] = []
    const { accepted } = await connectWithPrompts(
      { ...baseTarget, ...withAgent, identityFile: join(fakeHome, 'plain_key'), port },
      {
        answers: { password: null },
        onKeyboardInteractive: (kbiPrompts) => {
          challenges.push(...kbiPrompts.map((p) => p.prompt))
          return [OTP_CODE]
        }
      },
      prompts
    )
    expect(accepted).toHaveLength(1)
    expect(receivedMethods).toContain('publickey')
    expect(challenges).toEqual(['Verification code: '])
    expect(prompts).toEqual([])
  })

  it('never asks a publickey-only host for a password when an SSH agent is unavailable and no key exists', async () => {
    listedMethods = ['publickey']
    const prompts: SshCredentialKind[] = []
    await expect(
      connectWithPrompts(
        { ...baseTarget, ...withAgent, identityFileNone: true, port },
        { answers: { password: REMOTE_PASSWORD } },
        prompts
      )
    ).rejects.toThrow(/Failed to connect to agent/)
    expect(prompts).toEqual([])
  })

  it('keeps keyboard-interactive as a second factor after an SSH agent key is partially accepted', async () => {
    listedMethods = ['publickey']
    agentKeyNeedsChallenge = true
    const challenges: string[] = []
    onKeyboardAuth = (ctx) => {
      ctx.prompt([{ prompt: 'Verification code: ', echo: false }], (answers) => {
        if (answers[0] === OTP_CODE) {
          ctx.accept()
        } else {
          ctx.reject(['keyboard-interactive'])
        }
      })
    }
    const parsedKey = utils.parseKey(unencryptedKey)
    if (parsedKey instanceof Error) {
      throw parsedKey
    }
    const userKey: ParsedKey = Array.isArray(parsedKey) ? parsedKey[0] : parsedKey
    const agentPath =
      process.platform === 'win32'
        ? `\\\\.\\pipe\\orca-fallback-2fa-${process.pid}`
        : join(fakeHome, 'agent-2fa.sock')
    const agentServer: AgentServer = createServer((socket) => {
      const protocol = new AgentProtocol(false)
      protocol.on('identities', (request) => protocol.getIdentitiesReply(request, [userKey]))
      protocol.on('sign', (request, _key, data, options) => {
        protocol.signReply(request, userKey.sign(data, options.hash))
      })
      socket.on('error', () => {})
      socket.pipe(protocol).pipe(socket)
    })
    await new Promise<void>((resolve) => agentServer.listen(agentPath, resolve))
    try {
      const prompts: SshCredentialKind[] = []
      const { accepted } = await connectWithPrompts(
        { ...baseTarget, identityAgent: agentPath, identityFileNone: true, port },
        {
          onKeyboardInteractive: (kbiPrompts) => {
            challenges.push(...kbiPrompts.map((p) => p.prompt))
            return [OTP_CODE]
          }
        },
        prompts
      )
      expect(accepted).toHaveLength(1)
      expect(challenges).toEqual(['Verification code: '])
      expect(prompts).toEqual([])
    } finally {
      agentServer.close()
    }
  })

  async function withEmptyAgent<T>(run: (agentPath: string) => Promise<T>): Promise<T> {
    const agentPath =
      process.platform === 'win32'
        ? `\\\\.\\pipe\\orca-fallback-empty-${process.pid}-${Math.random().toString(36).slice(2)}`
        : join(fakeHome, `agent-empty-${Math.random().toString(36).slice(2)}.sock`)
    const agentServer: AgentServer = createServer((socket) => {
      const protocol = new AgentProtocol(false)
      protocol.on('identities', (request) => protocol.getIdentitiesReply(request, []))
      socket.on('error', () => {})
      socket.pipe(protocol).pipe(socket)
    })
    await new Promise<void>((resolve) => agentServer.listen(agentPath, resolve))
    try {
      return await run(agentPath)
    } finally {
      agentServer.close()
    }
  }

  it('falls back to a deferred encrypted IdentityFile after an explicit unencrypted key and empty SSH agent fail', async () => {
    listedMethods = ['publickey']
    acceptedPublicKey = encryptedKeyPubBlob
    await withEmptyAgent(async (agentPath) => {
      const resolved = parseSshGOutput(
        [
          'hostname 127.0.0.1',
          `port ${port}`,
          'user dev',
          `identityagent ${agentPath}`,
          `identityfile ${join(fakeHome, 'plain_key')}`,
          `identityfile ${join(fakeHome, 'work_key')}`
        ].join('\n')
      )
      const prompts: SshCredentialKind[] = []
      const { accepted } = await connectWithPrompts(
        { ...baseTarget, configHost: 'prod', source: 'ssh-config', port },
        { resolved, answers: { passphrase: 'key-passphrase' } },
        prompts
      )
      expect(accepted).toHaveLength(1)
      expect(prompts).toEqual(['passphrase'])
      // Do not re-offer the already-rejected unencrypted key on the deferred-key retry.
      expect(receivedPublicKeys).toHaveLength(2)
    })
  })

  it('falls back to a deferred default-path IdentityFile when another unencrypted IdentityFile is tried first with an empty SSH agent', async () => {
    listedMethods = ['publickey']
    acceptedPublicKey = defaultUnencryptedKeyPubBlob
    const defaultKeyPath = join(fakeHome, '.ssh', 'id_ed25519')
    writeFileSync(defaultKeyPath, defaultUnencryptedKey, { mode: 0o600 })
    try {
      await withEmptyAgent(async (agentPath) => {
        const resolved = parseSshGOutput(
          [
            'hostname 127.0.0.1',
            `port ${port}`,
            'user dev',
            `identityagent ${agentPath}`,
            `identityfile ${defaultKeyPath}`,
            `identityfile ${join(fakeHome, 'plain_key')}`
          ].join('\n')
        )
        const prompts: SshCredentialKind[] = []
        const { accepted } = await connectWithPrompts(
          { ...baseTarget, configHost: 'prod', source: 'ssh-config', port },
          { resolved },
          prompts
        )
        expect(accepted).toHaveLength(1)
        expect(prompts).toEqual([])
        expect(receivedPublicKeys).toHaveLength(2)
      })
    } finally {
      rmSync(defaultKeyPath, { force: true })
    }
  })

  it('skips deferred encrypted keys and prompts directly for a password when a host lists only password auth', async () => {
    listedMethods = ['password']
    await withEmptyAgent(async (agentPath) => {
      const resolved = parseSshGOutput(
        [
          'hostname 127.0.0.1',
          `port ${port}`,
          'user dev',
          `identityagent ${agentPath}`,
          `identityfile ${join(fakeHome, 'work_key')}`
        ].join('\n')
      )
      const prompts: SshCredentialKind[] = []
      const { accepted } = await connectWithPrompts(
        { ...baseTarget, configHost: 'pwd-only', source: 'ssh-config', port },
        { resolved, answers: { passphrase: 'key-passphrase', password: REMOTE_PASSWORD } },
        prompts
      )
      expect(accepted).toHaveLength(1)
      expect(prompts).toEqual(['password'])
    })
  })

  it('keeps deferred keys on retry after an agent key partially succeeds and a challenge is refused', async () => {
    listedMethods = ['publickey']
    agentKeyNeedsChallenge = true
    let challengeCount = 0
    onKeyboardAuth = (ctx) => {
      ctx.prompt([{ prompt: 'Verification code: ', echo: true }], (answers) => {
        challengeCount += 1
        if (answers[0] === OTP_CODE) {
          ctx.accept()
        } else {
          ctx.reject(['keyboard-interactive'])
        }
      })
    }
    const defaultKeyPath = join(fakeHome, '.ssh', 'id_ed25519')
    writeFileSync(defaultKeyPath, defaultUnencryptedKey, { mode: 0o600 })
    const parsedKey = utils.parseKey(unencryptedKey)
    if (parsedKey instanceof Error) {
      throw parsedKey
    }
    const agentKey: ParsedKey = Array.isArray(parsedKey) ? parsedKey[0] : parsedKey
    const agentPath =
      process.platform === 'win32'
        ? `\\\\.\\pipe\\orca-fallback-mfa-retry-${process.pid}`
        : join(fakeHome, 'agent-mfa-retry.sock')
    const agentServer: AgentServer = createServer((socket) => {
      const protocol = new AgentProtocol(false)
      protocol.on('identities', (request) => protocol.getIdentitiesReply(request, [agentKey]))
      protocol.on('sign', (request, _key, data, options) => {
        protocol.signReply(request, agentKey.sign(data, options.hash))
      })
      socket.on('error', () => {})
      socket.pipe(protocol).pipe(socket)
    })
    await new Promise<void>((resolve) => agentServer.listen(agentPath, resolve))
    try {
      const prompts: SshCredentialKind[] = []
      const { accepted } = await connectWithPrompts(
        { ...baseTarget, identityAgent: agentPath, port },
        {
          onKeyboardInteractive: () => [challengeCount === 0 ? 'wrong-code' : OTP_CODE]
        },
        prompts
      )
      expect(accepted).toHaveLength(1)
      expect(challengeCount).toBe(2)
      expect(prompts).toEqual([])
    } finally {
      agentServer.close()
      rmSync(defaultKeyPath, { force: true })
    }
  })

  it('preserves an explicit key that partially succeeded as factor 1 before prompting for a password', async () => {
    listedMethods = ['publickey']
    partialSuccessPublicKey = {
      key: unencryptedKeyPubBlob,
      nextMethods: ['publickey', 'password']
    }
    const defaultKeyPath = join(fakeHome, '.ssh', 'id_ed25519')
    writeFileSync(defaultKeyPath, defaultUnencryptedKey, { mode: 0o600 })
    try {
      await withEmptyAgent(async (agentPath) => {
        const resolved = parseSshGOutput(
          [
            'hostname 127.0.0.1',
            `port ${port}`,
            'user dev',
            `identityagent ${agentPath}`,
            `identityfile ${join(fakeHome, 'plain_key')}`,
            `identityfile ${defaultKeyPath}`
          ].join('\n')
        )
        const prompts: SshCredentialKind[] = []
        const { accepted } = await connectWithPrompts(
          { ...baseTarget, configHost: 'mfa-pwd', source: 'ssh-config', port },
          { resolved, answers: { password: REMOTE_PASSWORD } },
          prompts
        )
        expect(accepted).toHaveLength(1)
        expect(prompts).toEqual(['password'])
      })
    } finally {
      rmSync(defaultKeyPath, { force: true })
    }
  })

  it('recovers to keyboard-interactive when a deferred default key has an unsupported format', async () => {
    listedMethods = ['publickey', 'keyboard-interactive']
    onKeyboardAuth = (ctx) => {
      ctx.prompt([{ prompt: 'Verification code: ', echo: true }], (answers) => {
        if (answers[0] === OTP_CODE) {
          ctx.accept()
        } else {
          ctx.reject(['keyboard-interactive'])
        }
      })
    }
    const defaultKeyPath = join(fakeHome, '.ssh', 'id_ed25519')
    writeFileSync(defaultKeyPath, 'not-a-supported-private-key-format', { mode: 0o600 })
    try {
      const resolved = parseSshGOutput(
        [
          'hostname 127.0.0.1',
          `port ${port}`,
          'user dev',
          `identityagent ${join(fakeHome, 'missing-agent.sock')}`,
          `identityfile ${join(fakeHome, 'plain_key')}`,
          `identityfile ${defaultKeyPath}`
        ].join('\n')
      )
      const prompts: SshCredentialKind[] = []
      const { accepted } = await connectWithPrompts(
        { ...baseTarget, configHost: 'bad-default-key', source: 'ssh-config', port },
        { resolved, onKeyboardInteractive: () => [OTP_CODE] },
        prompts
      )
      expect(accepted).toHaveLength(1)
      expect(prompts).toEqual([])
    } finally {
      rmSync(defaultKeyPath, { force: true })
    }
  })

  it('excludes rejected deferred keys on the passphrase retry and reprompts when a cached passphrase cannot unlock the deferred key', async () => {
    listedMethods = ['publickey']
    acceptedPublicKey = encryptedKeyPubBlob
    const defaultKeyPath = join(fakeHome, '.ssh', 'id_ed25519')
    writeFileSync(defaultKeyPath, defaultUnencryptedKey, { mode: 0o600 })
    try {
      await withEmptyAgent(async (agentPath) => {
        const resolved = parseSshGOutput(
          [
            'hostname 127.0.0.1',
            `port ${port}`,
            'user dev',
            `identityagent ${agentPath}`,
            `identityfile ${join(fakeHome, 'plain_key')}`,
            `identityfile ${defaultKeyPath}`,
            `identityfile ${join(fakeHome, 'work_key')}`
          ].join('\n')
        )
        const prompts: SshCredentialKind[] = []
        const { accepted } = await connectWithPrompts(
          { ...baseTarget, configHost: 'multi-deferred', source: 'ssh-config', port },
          {
            resolved,
            cachedPassphrase: 'wrong-passphrase-for-other-key',
            answers: { passphrase: 'key-passphrase' }
          },
          prompts
        )
        expect(accepted).toHaveLength(1)
        expect(prompts).toEqual(['passphrase'])
        // plain_key (dial 1), defaultUnencryptedKey (dial 2), encrypted work_key (dial 3) — no repeats.
        expect(receivedPublicKeys).toHaveLength(3)
      })
    } finally {
      rmSync(defaultKeyPath, { force: true })
    }
  })

  it('does not reprompt for a passphrase when the cached passphrase already unlocked a rejected deferred key', async () => {
    listedMethods = ['publickey']
    acceptedPublicKey = null
    await withEmptyAgent(async (agentPath) => {
      const resolved = parseSshGOutput(
        [
          'hostname 127.0.0.1',
          `port ${port}`,
          'user dev',
          `identityagent ${agentPath}`,
          `identityfile ${join(fakeHome, 'plain_key')}`,
          `identityfile ${join(fakeHome, 'work_key')}`
        ].join('\n')
      )
      const prompts: SshCredentialKind[] = []
      await expect(
        connectWithPrompts(
          { ...baseTarget, configHost: 'cached-pass-rejected', source: 'ssh-config', port },
          {
            resolved,
            cachedPassphrase: 'key-passphrase',
            answers: { passphrase: 'key-passphrase' }
          },
          prompts
        )
      ).rejects.toThrow(/All configured authentication methods failed/)
      expect(prompts).toEqual([])
      expect(receivedPublicKeys).toHaveLength(2)
    })
  })
})
