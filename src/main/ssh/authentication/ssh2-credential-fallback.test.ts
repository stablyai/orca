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

function parseUserKey(privateKey: string, passphrase?: string): ParsedKey {
  const parsed = utils.parseKey(privateKey, passphrase)
  if (parsed instanceof Error) {
    throw parsed
  }
  return Array.isArray(parsed) ? parsed[0] : parsed
}

let server: Server
let port: number
let listedMethods: AuthenticationType[]
let receivedMethods: AuthenticationType[]
let receivedPublicKeys: Buffer[]
let acceptedPublicKey: Buffer | null
let onKeyboardAuth: ((ctx: KeyboardAuthContext) => void) | null
let secondFactor: 'keyboard-interactive' | 'password' | null

beforeEach(() => {
  listedMethods = ['publickey', 'password']
  receivedMethods = []
  receivedPublicKeys = []
  acceptedPublicKey = null
  onKeyboardAuth = null
  secondFactor = null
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
      let keyAccepted = false
      client.on('authentication', (ctx) => {
        receivedMethods.push(ctx.method)
        if (ctx.method === 'publickey' && !ctx.signature) {
          receivedPublicKeys.push(ctx.key.data)
        }
        if (
          ctx.method === 'publickey' &&
          secondFactor &&
          (!acceptedPublicKey || acceptedPublicKey.equals(ctx.key.data))
        ) {
          if (ctx.signature) {
            keyAccepted = true
            ctx.reject([secondFactor], true)
          } else {
            ctx.accept()
          }
          return
        }
        if (ctx.method === 'publickey' && acceptedPublicKey?.equals(ctx.key.data)) {
          ctx.accept()
          return
        }
        if (ctx.method === 'keyboard-interactive' && onKeyboardAuth) {
          onKeyboardAuth(ctx)
          return
        }
        if (
          ctx.method === 'password' &&
          ctx.password === REMOTE_PASSWORD &&
          (!secondFactor || keyAccepted)
        ) {
          ctx.accept()
          return
        }
        ctx.reject(listedMethods)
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
  resolved?: SshResolvedConfig
  includePrivateKey?: boolean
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
  const connect = async (config: ConnectConfig): Promise<void> => {
    await ssh2Connect(config, scenario.onKeyboardInteractive)
    accepted.push(config)
  }
  const resolved = scenario.resolved ?? null
  const config = buildConnectConfig(target, resolved, {
    includePrivateKey: scenario.includePrivateKey
  })
  if (passphrase) {
    config.passphrase = passphrase
  }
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

  it('authenticates the first factor again on a fresh publickey,password connection', async () => {
    listedMethods = ['publickey']
    secondFactor = 'password'
    const { prompts } = await connectWithPrompts(
      { ...baseTarget, ...withAgent, identityFile: join(fakeHome, 'plain_key'), port },
      { answers: { password: REMOTE_PASSWORD } }
    )
    expect(prompts).toEqual(['password'])
    expect(receivedMethods.at(-1)).toBe('password')
  })

  it.each([withAgent, noAgent])(
    'asks once after a stale passphrase with agent $identityAgent',
    async (auth) => {
      listedMethods = ['publickey']
      acceptedPublicKey = parseUserKey(encryptedKey, 'key-passphrase').getPublicSSH()
      const { prompts, passphrase } = await connectWithPrompts(
        { ...baseTarget, ...auth, port },
        { cachedPassphrase: 'stale', answers: { passphrase: 'key-passphrase' } }
      )
      expect(prompts).toEqual(['passphrase'])
      expect(passphrase).toBe('key-passphrase')
    }
  )

  it('keeps forwarding when a locked key prevents sending the cached password', async () => {
    listedMethods = ['password']
    const { accepted, prompts } = await connectWithPrompts(
      { ...baseTarget, ...withAgent, identityFile: join(fakeHome, 'work_key'), port },
      {
        includePrivateKey: true,
        cachedPassword: REMOTE_PASSWORD,
        resolved: parseSshGOutput('forwardagent yes')
      }
    )
    expect(prompts).toEqual([])
    expect(accepted[0]).toMatchObject({ agent: withAgent.identityAgent, agentForward: true })
    expect(receivedMethods).toEqual(['none', 'password'])
  })

  it('keeps keyboard-interactive as a second factor after an SSH agent key is partially accepted', async () => {
    listedMethods = ['publickey']
    secondFactor = 'keyboard-interactive'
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
    const userKey = parseUserKey(unencryptedKey)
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

  const resolvedHost = (...extra: string[]) =>
    parseSshGOutput(['hostname 127.0.0.1', `port ${port}`, 'user dev', ...extra].join('\n'))
  const resolvedKeys = (files: string[], agent = withAgent.identityAgent, ...extra: string[]) =>
    resolvedHost(`identityagent ${agent}`, ...extra, ...files.map((f) => `identityfile ${f}`))
  const plainKeyPath = join(fakeHome, 'plain_key')
  const workKeyPath = join(fakeHome, 'work_key')
  const configTarget = { ...baseTarget, configHost: 'prod', source: 'ssh-config' as const }

  it('signs in with an unencrypted default-path key after another key and the agent fail', async () => {
    const defaultKey = utils.generateKeyPairSync('ecdsa', { bits: 256 }).private
    const defaultKeyPath = join(fakeHome, '.ssh', 'id_ed25519')
    acceptedPublicKey = parseUserKey(defaultKey).getPublicSSH()
    writeFileSync(defaultKeyPath, defaultKey, { mode: 0o600 })
    try {
      const { prompts, accepted } = await connectWithPrompts(configTarget, {
        resolved: resolvedKeys(
          [plainKeyPath, defaultKeyPath],
          withAgent.identityAgent,
          'forwardagent yes'
        )
      })
      expect(accepted).toHaveLength(1)
      expect(accepted[0]).toMatchObject({ agent: withAgent.identityAgent, agentForward: true })
      expect(prompts).toEqual([])
    } finally {
      rmSync(defaultKeyPath, { force: true })
    }
  })

  it('signs in with a deferred explicit encrypted key after an explicit unencrypted key and agent fail, without re-sending the rejected key', async () => {
    const plainKeyPub = parseUserKey(unencryptedKey).getPublicSSH()
    const workKeyPub = parseUserKey(encryptedKey, 'key-passphrase').getPublicSSH()
    acceptedPublicKey = workKeyPub
    const { prompts, accepted, passphrase } = await connectWithPrompts(configTarget, {
      answers: { passphrase: 'key-passphrase' },
      resolved: resolvedKeys(
        [plainKeyPath, workKeyPath],
        withAgent.identityAgent,
        'forwardagent yes'
      )
    })
    expect(accepted).toHaveLength(1)
    expect(accepted[0]).toMatchObject({ agent: withAgent.identityAgent, agentForward: true })
    expect(prompts).toEqual(['passphrase'])
    expect(passphrase).toBe('key-passphrase')
    expect(receivedPublicKeys).toEqual([plainKeyPub, workKeyPub])
  })

  it('uses a cached password only after the deferred key succeeds and never replays a refused password', async () => {
    listedMethods = ['publickey']
    secondFactor = 'password'
    acceptedPublicKey = parseUserKey(encryptedKey, 'key-passphrase').getPublicSSH()
    const scenario = {
      cachedPassphrase: 'key-passphrase',
      cachedPassword: REMOTE_PASSWORD,
      host: { hasCredentialPrompter: () => false },
      resolved: resolvedKeys([plainKeyPath, workKeyPath])
    }
    const { prompts } = await connectWithPrompts(configTarget, scenario)
    expect(prompts).toEqual([])
    expect(receivedPublicKeys).toEqual([
      parseUserKey(unencryptedKey).getPublicSSH(),
      acceptedPublicKey
    ])
    expect(receivedMethods.at(-1)).toBe('password')

    listedMethods = ['publickey', 'password']
    receivedMethods = []
    const refusedCalls = vi.fn()
    await expect(
      connectWithPrompts(configTarget, {
        ...scenario,
        cachedPassword: 'wrong-password',
        host: { hasCredentialPrompter: () => true, markCachedPasswordRefused: refusedCalls }
      })
    ).rejects.toThrow(/All configured authentication methods failed/)
    expect(receivedMethods.filter((method) => method === 'password')).toEqual(['password'])
    expect(refusedCalls).toHaveBeenCalled()
  })

  it('signs in with a deferred encrypted default-path key after an explicit unencrypted key and agent fail', async () => {
    const plainKeyPub = parseUserKey(unencryptedKey).getPublicSSH()
    const defaultEncryptedPub = parseUserKey(encryptedKey, 'key-passphrase').getPublicSSH()
    acceptedPublicKey = defaultEncryptedPub
    const { prompts, accepted } = await connectWithPrompts(configTarget, {
      answers: { passphrase: 'key-passphrase' },
      resolved: resolvedKeys([plainKeyPath, join(fakeHome, '.ssh', 'id_ecdsa')])
    })
    expect(accepted).toHaveLength(1)
    expect(prompts).toEqual(['passphrase'])
    expect(receivedPublicKeys).toEqual([plainKeyPub, defaultEncryptedPub])
  })

  it('reuses a cached passphrase for a deferred encrypted key without prompting, and recovers a secondary encrypted key after a stale passphrase', async () => {
    const plainKeyPub = parseUserKey(unencryptedKey).getPublicSSH()
    const workKeyPub = parseUserKey(encryptedKey, 'key-passphrase').getPublicSSH()
    acceptedPublicKey = workKeyPub
    const resolved = resolvedKeys([plainKeyPath, workKeyPath])
    const cachedResult = await connectWithPrompts(configTarget, {
      cachedPassphrase: 'key-passphrase',
      resolved,
      host: { hasCredentialPrompter: () => false }
    })
    expect(cachedResult.accepted).toHaveLength(1)
    expect(cachedResult.prompts).toEqual([])

    const staleResult = await connectWithPrompts(configTarget, {
      cachedPassphrase: 'stale-passphrase',
      answers: { passphrase: 'key-passphrase' },
      resolved
    })
    expect(staleResult.accepted).toHaveLength(1)
    expect(staleResult.prompts).toEqual(['passphrase'])
    expect(staleResult.passphrase).toBe('key-passphrase')

    receivedPublicKeys = []
    const noAgentSecondary = await connectWithPrompts(configTarget, {
      cachedPassphrase: 'stale-passphrase',
      answers: { passphrase: 'key-passphrase' },
      resolved: resolvedKeys([plainKeyPath, workKeyPath], 'none')
    })
    expect(noAgentSecondary.accepted).toHaveLength(1)
    expect(noAgentSecondary.prompts).toEqual(['passphrase'])
    expect(receivedPublicKeys).toEqual([plainKeyPub, workKeyPub])

    const secondEncrypted = utils.generateKeyPairSync('ecdsa', {
      bits: 256,
      passphrase: 'second-passphrase',
      cipher: 'aes256-ctr',
      rounds: 1
    }).private
    const secondKeyPath = join(fakeHome, 'second_work_key')
    writeFileSync(secondKeyPath, secondEncrypted, { mode: 0o600 })
    try {
      listedMethods = ['publickey']
      acceptedPublicKey = parseUserKey(secondEncrypted, 'second-passphrase').getPublicSSH()
      const passAnswers = ['key-passphrase', 'second-passphrase']
      const twoLocked = await connectWithPrompts(configTarget, {
        resolved: resolvedKeys([workKeyPath, secondKeyPath], 'none'),
        host: { requestCredential: async () => passAnswers.shift() ?? null }
      })
      expect(twoLocked.accepted).toHaveLength(1)
      expect(passAnswers).toEqual([])
    } finally {
      rmSync(secondKeyPath, { force: true })
    }
  })

  it('falls back to password when a deferred encrypted key cannot be unlocked, and skips password on a publickey-only host', async () => {
    const resolved = resolvedKeys([plainKeyPath, workKeyPath])
    const skipped: SkippedIdentityFiles = new Map()
    const passwordFallback = await connectWithPrompts(configTarget, {
      answers: { passphrase: 'wrong', password: REMOTE_PASSWORD },
      resolved,
      skippedIdentityFiles: skipped
    })
    expect(passwordFallback.accepted).toHaveLength(1)
    expect(passwordFallback.prompts).toEqual(['passphrase', 'password'])
    expect(skipped.get(workKeyPath)).toBe('it could not be unlocked')

    listedMethods = ['publickey']
    receivedMethods = []
    const keyOnlyPrompts: SshCredentialKind[] = []
    await expect(
      connectWithPrompts(
        configTarget,
        { answers: { passphrase: 'wrong', password: REMOTE_PASSWORD }, resolved },
        keyOnlyPrompts
      )
    ).rejects.toThrow(/bad passphrase/)
    expect(keyOnlyPrompts).toEqual(['passphrase'])
    expect(receivedMethods).not.toContain('password')
  })

  it('tries Kerberos before prompting for a deferred encrypted key passphrase', async () => {
    const probeSystemSsh = vi.fn(async () => {})
    const resolved = resolvedKeys(
      [plainKeyPath, workKeyPath],
      withAgent.identityAgent,
      'gssapiauthentication yes'
    )
    const { prompts } = await connectWithPrompts(
      { ...baseTarget, source: 'manual', port },
      { answers: { passphrase: 'key-passphrase' }, resolved, host: { probeSystemSsh } }
    )
    expect(probeSystemSsh).toHaveBeenCalledTimes(1)
    expect(probeSystemSsh).toHaveBeenCalledWith(resolved, true)
    expect(prompts).toEqual([])
  })

  it('prompts straight for password without asking for a key passphrase on a password-only host', async () => {
    listedMethods = ['password']
    const defaultKeyResult = await connectWithPrompts(
      { ...baseTarget, ...withAgent, port },
      { answers: { passphrase: 'key-passphrase', password: REMOTE_PASSWORD } }
    )
    expect(defaultKeyResult.accepted).toHaveLength(1)
    expect(defaultKeyResult.prompts).toEqual(['password'])
    expect(receivedMethods).not.toContain('publickey')

    receivedMethods = []
    const explicitAndEncryptedResult = await connectWithPrompts(configTarget, {
      answers: { passphrase: 'key-passphrase', password: REMOTE_PASSWORD },
      resolved: resolvedKeys(
        [plainKeyPath, workKeyPath],
        withAgent.identityAgent,
        'forwardagent yes'
      )
    })
    expect(explicitAndEncryptedResult.accepted[0]).toMatchObject({
      agent: withAgent.identityAgent,
      agentForward: true
    })
    expect(explicitAndEncryptedResult.accepted[0].privateKey).toBeUndefined()
    expect(explicitAndEncryptedResult.prompts).toEqual(['password'])
    expect(receivedMethods).not.toContain('publickey')

    receivedMethods = []
    const discoveredAfterGssapi = await connectWithPrompts(
      { ...baseTarget, ...noAgent, port },
      {
        answers: { passphrase: 'key-passphrase', password: REMOTE_PASSWORD },
        gssapiProbeError: new Error('System SSH connection timed out')
      }
    )
    expect(discoveredAfterGssapi.accepted).toHaveLength(1)
    expect(discoveredAfterGssapi.prompts).toEqual(['password'])
  })

  it('retains a partially accepted deferred key for password MFA and preserves forwarding without mutating a superseded attempt', async () => {
    listedMethods = ['publickey', 'keyboard-interactive']
    secondFactor = 'password'
    acceptedPublicKey = parseUserKey(encryptedKey, 'key-passphrase').getPublicSSH()
    const { prompts, accepted } = await connectWithPrompts(configTarget, {
      answers: { passphrase: 'key-passphrase', password: REMOTE_PASSWORD },
      resolved: resolvedKeys(
        [plainKeyPath, workKeyPath],
        withAgent.identityAgent,
        'forwardagent yes'
      )
    })
    expect(accepted).toHaveLength(1)
    expect(accepted[0]).toMatchObject({ agent: withAgent.identityAgent, agentForward: true })
    expect(prompts).toEqual(['passphrase', 'password'])
    expect(receivedMethods.at(-1)).toBe('password')

    let current = true
    const cachedPasswordSetter = vi.fn()
    await expect(
      connectWithPrompts(configTarget, {
        resolved: resolvedKeys([plainKeyPath, workKeyPath]),
        host: {
          isCurrentAttempt: () => current,
          setCachedPassword: cachedPasswordSetter,
          requestCredential: async (kind) => {
            if (kind === 'password') {
              current = false
              return REMOTE_PASSWORD
            }
            return 'key-passphrase'
          }
        }
      })
    ).rejects.toThrow(/cancelled/)
    expect(cachedPasswordSetter).not.toHaveBeenCalled()
  })

  it('completes keyboard-interactive and password MFA for an unencrypted default-path key with agent forwarding preserved', async () => {
    const defaultKey = utils.generateKeyPairSync('ecdsa', { bits: 256 }).private
    const defaultKeyPath = join(fakeHome, '.ssh', 'id_ed25519')
    listedMethods = ['publickey']
    secondFactor = 'keyboard-interactive'
    acceptedPublicKey = parseUserKey(defaultKey).getPublicSSH()
    const challenges: string[] = []
    onKeyboardAuth = (ctx) => {
      ctx.prompt('Verification code: ', (answers) => {
        if (answers[0] === OTP_CODE) {
          ctx.accept()
        } else {
          ctx.reject(['keyboard-interactive'])
        }
      })
    }
    writeFileSync(defaultKeyPath, defaultKey, { mode: 0o600 })
    try {
      const resolved = resolvedKeys(
        [plainKeyPath, defaultKeyPath],
        withAgent.identityAgent,
        'forwardagent yes'
      )
      const kbiResult = await connectWithPrompts(configTarget, {
        resolved,
        onKeyboardInteractive: (kbiPrompts) => {
          challenges.push(...kbiPrompts.map((p) => p.prompt))
          return [OTP_CODE]
        }
      })
      expect(kbiResult.accepted).toHaveLength(1)
      expect(kbiResult.accepted[0]).toMatchObject({
        agent: withAgent.identityAgent,
        agentForward: true
      })
      expect(challenges).toEqual(['Verification code: '])
      expect(kbiResult.prompts).toEqual([])

      secondFactor = 'password'
      receivedPublicKeys = []
      const directFallbackMfa = await connectWithPrompts(configTarget, {
        answers: { password: REMOTE_PASSWORD },
        resolved
      })
      expect(directFallbackMfa.accepted).toHaveLength(1)
      expect(directFallbackMfa.accepted[0]).toMatchObject({
        agent: withAgent.identityAgent,
        agentForward: true
      })
      expect(directFallbackMfa.prompts).toEqual(['password'])
      expect(receivedPublicKeys).toEqual([
        parseUserKey(unencryptedKey).getPublicSSH(),
        acceptedPublicKey,
        acceptedPublicKey
      ])
    } finally {
      rmSync(defaultKeyPath, { force: true })
    }
  })
})
