import { generateKeyPairSync } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Server, type KeyboardAuthContext } from 'ssh2'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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

describe('keyboard-interactive password handling', () => {
  let home: string
  let server: Server
  let serverPort: number
  let listedMethods: ('publickey' | 'keyboard-interactive')[]
  let signIn: (ask: (prompt: string) => Promise<string>) => Promise<boolean>
  let userAnswers: string[]
  let prompts: string[]
  let connection: SshConnection

  beforeEach(async () => {
    home = mkdtempSync(join(tmpdir(), 'orca-ssh-password-'))
    vi.stubEnv('HOME', home)
    vi.stubEnv('USERPROFILE', home)
    vi.stubEnv('SSH_AUTH_SOCK', '')
    prompts = []
    listedMethods = ['keyboard-interactive']
    server = new Server({ hostKeys: [hostKey] }, (client) => {
      client.on('error', () => {})
      client.on('authentication', (context) => {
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
    serverPort = address.port
    connection = new SshConnection(
      { id: 'target-1', label: 'host', host: '127.0.0.1', port: serverPort, username: 'user' },
      {
        onStateChange: () => {},
        onCredentialRequest: async (_targetId, kind, detail) => {
          prompts.push(kind === 'password' ? 'login password' : detail)
          return userAnswers.shift() ?? null
        }
      }
    )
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
    'New password required. Confirm password: '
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

  it('runs keyboard-interactive challenges when the configured SSH agent is unavailable', async () => {
    listedMethods = ['publickey', 'keyboard-interactive']
    const unavailableAgent =
      process.platform === 'win32'
        ? `\\\\.\\pipe\\orca-missing-agent-${process.pid}-${Date.now()}`
        : join(home, 'missing-agent.sock')
    await connection.disconnect()
    connection = new SshConnection(
      {
        id: 'target-agent-missing',
        label: 'host',
        host: '127.0.0.1',
        port: serverPort,
        username: 'user',
        identityAgent: unavailableAgent
      },
      {
        onStateChange: () => {},
        onCredentialRequest: async (_targetId, kind, detail) => {
          prompts.push(kind === 'password' ? 'login password' : detail)
          return userAnswers.shift() ?? null
        }
      }
    )

    let password = 'old'
    let expired = true
    signIn = async (ask) => {
      if ((await ask('Password: ')) !== password) {
        return false
      }
      if (expired) {
        const next = await ask('New UNIX password: ')
        if ((await ask('Retype new UNIX password: ')) !== next) {
          return false
        }
        password = next
        expired = false
      }
      return true
    }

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
    expect(connection.getState().status).toBe('connected')
    expect(connection.getReusableCredentials()).toEqual({ password: 'new', passphrase: null })
  })
})
