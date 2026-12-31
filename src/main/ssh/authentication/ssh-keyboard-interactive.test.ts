import { generateKeyPairSync } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  Server,
  utils,
  type AuthenticationType,
  type KeyboardAuthContext,
  type PasswordAuthContext
} from 'ssh2'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SshTarget } from '#shared/remote-runtime/ssh/ssh-types'
import { SshConnection } from '../connection/ssh-connection'

vi.mock(import('../config/ssh-g-config-resolution'), async (importOriginal) => ({
  ...(await importOriginal()),
  resolveWithSshG: async () => null
}))

// ssh2's own ed25519 generator sometimes writes a key that ssh2 cannot parse.
const { privateKey: hostKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' }
})
const { private: lockedKey } = utils.generateKeyPairSync('ecdsa', {
  bits: 256,
  passphrase: 'key-passphrase',
  cipher: 'aes256-ctr',
  rounds: 1
})

describe('keyboard-interactive password handling', () => {
  let home: string
  let server: Server
  let signIn: (ask: (prompt: string) => Promise<string>) => Promise<boolean>
  let checkPassword: (context: PasswordAuthContext) => void
  let listedMethods: AuthenticationType[]
  let userAnswers: (string | null)[]
  let prompts: string[]
  let target: SshTarget
  let connection: SshConnection

  beforeEach(async () => {
    home = mkdtempSync(join(tmpdir(), 'orca-ssh-password-'))
    vi.stubEnv('HOME', home)
    vi.stubEnv('USERPROFILE', home)
    vi.stubEnv('SSH_AUTH_SOCK', '')
    prompts = []
    listedMethods = ['keyboard-interactive']
    checkPassword = (context) => context.reject(listedMethods)
    server = new Server({ hostKeys: [hostKey] }, (client) => {
      client.on('error', () => {})
      client.on('authentication', (context) => {
        if (context.method === 'password') {
          checkPassword(context)
          return
        }
        if (context.method !== 'keyboard-interactive') {
          context.reject(listedMethods)
          return
        }
        void signIn((prompt) => askClient(context, prompt)).then((accepted) =>
          accepted ? context.accept() : context.reject(listedMethods)
        )
      })
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') {
      throw new Error('Expected a TCP address')
    }
    target = {
      id: 'target-1',
      label: 'host',
      host: '127.0.0.1',
      port: address.port,
      username: 'user'
    }
    connection = new SshConnection(target, {
      onStateChange: () => {},
      onCredentialRequest: async (_targetId, kind, detail) => {
        const names = { password: 'login password', passphrase: 'key passphrase' }
        prompts.push(kind === 'keyboard-interactive' ? detail : names[kind])
        return userAnswers.shift() ?? null
      }
    })
  })

  afterEach(async () => {
    await connection.disconnect()
    server.close()
    vi.unstubAllEnvs()
    rmSync(home, { recursive: true, force: true })
  })

  function askClient(context: KeyboardAuthContext, prompt: string): Promise<string> {
    return new Promise((resolve) => {
      context.prompt([{ prompt, echo: false }], (answers) => resolve(answers[0] ?? ''))
    })
  }

  it('signs in again with a new password only after the host accepted it', async () => {
    let password = 'old'
    let expired = true
    const heldBetweenPrompts: boolean[] = []
    signIn = async (ask) => {
      if ((await ask('Password: ')) !== password) {
        return false
      }
      if (expired) {
        const next = await ask('New UNIX password: ')
        heldBetweenPrompts.push(connection.isAwaitingCredential())
        if ((await ask('Retype new UNIX password: ')) !== next) {
          return false
        }
        password = next
        expired = false
      }
      return true
    }

    // The mistyped confirmation fails the first handshake; the login password is then asked for again.
    userAnswers = ['old', 'new', 'typo', 'old', 'new', 'new']
    await connection.connect()
    expect(prompts).toEqual([
      'login password',
      'New UNIX password:',
      'Retype new UNIX password:',
      'login password',
      'New UNIX password:',
      'Retype new UNIX password:'
    ])
    expect(heldBetweenPrompts).toEqual([true, true])
    expect(connection.getReusableCredentials()).toEqual({ password: 'new', passphrase: null })

    prompts = []
    await connection.reconnect()
    expect(connection.getState().status).toBe('connected')
    expect(prompts).toEqual([])
  })

  it('never saves the answers of a rejected password change', async () => {
    let expired = true
    signIn = async (ask) => {
      if ((await ask('Password: ')) !== 'old') {
        return false
      }
      if (expired) {
        await ask('New password: ')
        await ask('Confirm password: ')
        expired = false
        return false
      }
      return true
    }

    userAnswers = ['old', 'new', 'typo', 'old']
    await connection.connect()
    expect(prompts).toEqual([
      'login password',
      'New password:',
      'Confirm password:',
      'login password'
    ])
    expect(connection.getReusableCredentials()).toEqual({ password: 'old', passphrase: null })
  })

  it.each([
    'New password: ',
    'Enter new password. Minimum 8 characters: ',
    'New password required. New UNIX password: ',
    'New password required. Confirm password: ',
    // Why: a combined password + MFA code prompt was answered with the saved password alone.
    'Password and verification code: '
  ])('never answers %j with the saved password', async (prompt) => {
    signIn = async (ask) => (await ask('Password: ')) === 'old'
    userAnswers = ['old']
    await connection.connect()

    prompts = []
    const received: string[] = []
    signIn = async (ask) => {
      received.push(await ask(prompt))
      return true
    }
    userAnswers = ['new']
    await connection.reconnect()
    expect(received).toEqual(['new'])
    expect(prompts).toEqual([prompt.trim()])
  })

  it.each([
    {
      name: 'asks again for a refused saved password after an explicit key',
      identityKey: hostKey,
      password: 'new',
      passwordMethodWorks: true,
      expectedRefused: ['old'],
      expectedPrompts: ['login password', 'Code:']
    },
    {
      name: 'asks again for a refused saved password after a locked key stays locked',
      identityKey: lockedKey,
      password: 'new',
      passwordMethodWorks: true,
      expectedRefused: ['old'],
      expectedPrompts: ['key passphrase', 'login password', 'Code:']
    },
    {
      name: 'reuses a saved password the host takes only as a challenge answer',
      identityKey: null,
      password: 'old',
      passwordMethodWorks: false,
      expectedRefused: [],
      expectedPrompts: ['Code:']
    },
    {
      name: 'reuses a saved password the host accepted as a first step',
      identityKey: null,
      password: 'old',
      passwordMethodWorks: true,
      expectedRefused: [],
      expectedPrompts: ['Code:']
    }
  ])('without an SSH agent, $name', async (scenario) => {
    const { password, identityKey } = scenario
    signIn = async (ask) => (await ask('Password: ')) === 'old'
    userAnswers = ['old']
    await connection.connect()

    if (identityKey) {
      target.identityFile = join(home, 'identity-key')
      writeFileSync(target.identityFile, identityKey, { mode: 0o600 })
    }
    vi.stubEnv(
      'SSH_AUTH_SOCK',
      process.platform === 'win32'
        ? `\\\\.\\pipe\\orca-missing-agent-${process.pid}`
        : join(home, 'missing-agent.sock')
    )
    listedMethods = ['publickey', 'password', 'keyboard-interactive']
    const refused: string[] = []
    const isRight = (value: string): boolean => {
      if (value !== password) {
        refused.push(value)
      }
      return value === password
    }
    checkPassword = (context) =>
      scenario.passwordMethodWorks && isRight(context.password)
        ? context.reject(['publickey', 'keyboard-interactive'], true)
        : context.reject(listedMethods)
    signIn = async (ask) => isRight(await ask('Password: ')) && (await ask('Code: ')) === '123456'
    prompts = []
    userAnswers = password === 'old' ? ['123456'] : [password, '123456']
    if (identityKey === lockedKey) {
      userAnswers.unshift(null)
    }
    await connection.reconnect()

    expect(connection.getState().status).toBe('connected')
    expect(refused).toEqual(scenario.expectedRefused)
    expect(prompts).toEqual(scenario.expectedPrompts)
  })
})
