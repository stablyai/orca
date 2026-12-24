import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Client, Server, utils, type AuthenticationType, type ConnectConfig } from 'ssh2'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import type { SshCredentialKind } from '../connection/ssh-connection-callbacks'
import { buildConnectConfig } from '../connection/ssh-connect-config'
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
// ECDSA: ssh2 writes an unreadable ed25519 key whenever its public half starts with a zero byte.
const encryptedKey = utils.generateKeyPairSync('ecdsa', {
  bits: 256,
  passphrase: 'key-passphrase',
  cipher: 'aes256-ctr',
  rounds: 1
}).private

let server: Server
let port: number
let listedMethods: AuthenticationType[]
let receivedMethods: AuthenticationType[]

beforeEach(() => {
  listedMethods = ['publickey', 'password']
  receivedMethods = []
})

beforeAll(async () => {
  mkdirSync(join(fakeHome, '.ssh'))
  writeFileSync(join(fakeHome, '.ssh', 'id_ecdsa'), encryptedKey, { mode: 0o600 })
  writeFileSync(join(fakeHome, 'work_key'), encryptedKey, { mode: 0o600 })
  // Like the reported host: neither key is authorized, the account password is.
  server = new Server(
    { hostKeys: [utils.generateKeyPairSync('ecdsa', { bits: 256 }).private] },
    (client) => {
      client.on('authentication', (ctx) => {
        receivedMethods.push(ctx.method)
        if (ctx.method === 'password' && ctx.password === REMOTE_PASSWORD) {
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

function ssh2Connect(config: ConnectConfig): Promise<void> {
  return new Promise((resolve, reject) => {
    const client = new Client()
    client.on('ready', () => {
      client.end()
      resolve()
    })
    client.on('error', reject)
    try {
      client.connect(config)
    } catch (error) {
      reject(error)
    }
  })
}

type FallbackScenario = {
  answers?: Partial<Record<SshCredentialKind, string | null>>
  cachedPassword?: string
  skippedIdentityFiles?: SkippedIdentityFiles
  host?: Partial<Ssh2CredentialFallbackHost>
}

async function connectWithPrompts(
  target: SshTarget,
  scenario: FallbackScenario,
  prompts: SshCredentialKind[] = []
): Promise<{ prompts: SshCredentialKind[]; accepted: ConnectConfig[]; passphrase: string | null }> {
  const accepted: ConnectConfig[] = []
  let passphrase: string | null = null
  let password = scenario.cachedPassword ?? null
  const connect = async (config: ConnectConfig): Promise<void> => {
    await ssh2Connect(config)
    accepted.push(config)
  }
  const config = buildConnectConfig(target, null)
  if (password) {
    config.password = password
  }
  await connect(config).catch((err: unknown) =>
    recoverFailedSsh2Attempt(
      err,
      {
        config,
        resolved: null,
        effectiveProxy: undefined,
        skippedIdentityFiles: scenario.skippedIdentityFiles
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
  const withAgent = { identityAgent: join(fakeHome, 'missing-agent.sock') }
  const noAgent = { identityAgent: 'none' }
  const configuredKey = { ...noAgent, identityFile: join(fakeHome, 'work_key') }

  // A locked key in the config fails ssh2 before any auth, so an accepted password proves the key was dropped.
  it.each([
    ['cancelled, no agent', noAgent, null, null],
    ['wrong, after agent', withAgent, 'wrong', null],
    ['wrong for a configured key', configuredKey, 'wrong', null],
    ['right but refused, no agent', noAgent, 'key-passphrase', 'key-passphrase']
  ])(
    'falls back to password auth when the passphrase is %s',
    async (_name, auth, answer, keptPassphrase) => {
      const { prompts, accepted, passphrase } = await connectWithPrompts(
        { ...baseTarget, ...auth, port },
        { answers: { passphrase: answer, password: REMOTE_PASSWORD } }
      )
      expect(prompts).toEqual(['passphrase', 'password'])
      expect(accepted).toHaveLength(1)
      expect(accepted[0].password).toBe(REMOTE_PASSWORD)
      expect(passphrase).toBe(keptPassphrase)
    }
  )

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

  it('reuses a cached password past the locked key on a reconnect that cannot prompt', async () => {
    const { prompts, accepted } = await connectWithPrompts(
      { ...baseTarget, ...noAgent, port },
      { cachedPassword: REMOTE_PASSWORD, host: { hasCredentialPrompter: () => false } }
    )
    expect(prompts).toEqual([])
    expect(accepted[0].password).toBe(REMOTE_PASSWORD)
  })

  it('keeps a cached password from a key-only host and asks for the passphrase instead', async () => {
    listedMethods = ['publickey']
    const prompts: SshCredentialKind[] = []
    await expect(
      connectWithPrompts(
        { ...baseTarget, ...noAgent, port },
        { cachedPassword: REMOTE_PASSWORD },
        prompts
      )
    ).rejects.toThrow(/no passphrase given/)
    expect(prompts).toEqual(['passphrase'])
    expect(receivedMethods).toContain('none')
    expect(receivedMethods).not.toContain('password')
  })

  it('names the skipped key when the password is refused too', async () => {
    const skippedIdentityFiles: SkippedIdentityFiles = new Map()
    await expect(
      connectWithPrompts(
        { ...baseTarget, ...noAgent, port },
        { skippedIdentityFiles, answers: { passphrase: 'wrong', password: 'wrong' } }
      )
    ).rejects.toThrow(/All configured authentication methods failed/)
    expect([...skippedIdentityFiles]).toEqual([['~/.ssh/id_ecdsa', 'it could not be unlocked']])
  })
})
