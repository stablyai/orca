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

// One failed redial spends the reconnect ladder.
vi.mock(import('../connection/ssh-connection-timing'), async (importOriginal) => ({
  ...(await importOriginal()),
  RECONNECT_BACKOFF_MS: [1]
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
  let signIn: (ask: (prompt: string) => Promise<string>) => Promise<boolean>
  let userAnswers: string[]
  let prompts: string[]
  let refusesConnections: boolean
  let connection: SshConnection

  beforeEach(async () => {
    home = mkdtempSync(join(tmpdir(), 'orca-ssh-password-'))
    vi.stubEnv('HOME', home)
    vi.stubEnv('USERPROFILE', home)
    vi.stubEnv('SSH_AUTH_SOCK', '')
    prompts = []
    refusesConnections = false
    server = new Server({ hostKeys: [hostKey] }, (client) => {
      client.on('error', () => {})
      if (refusesConnections) {
        client.end()
        return
      }
      client.on('authentication', (context) => {
        if (context.method !== 'keyboard-interactive') {
          context.reject(['keyboard-interactive'])
          return
        }
        void signIn((prompt) => askClient(context, prompt)).then((accepted) =>
          accepted ? context.accept() : context.reject(['keyboard-interactive'])
        )
      })
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') {
      throw new Error('Expected a TCP address')
    }
    connection = new SshConnection(
      { id: 'target-1', label: 'host', host: '127.0.0.1', port: address.port, username: 'user' },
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

  // Catches a prompt, or an account lockout, from redials that run while nobody is there.
  it('redials a given-up host without asking, and stops once the host refuses that', async () => {
    let password = 'old'
    let code: string | null = null
    let logins = 0
    signIn = async (ask) => {
      logins += 1
      // Like PAM, a wrong password is asked for once more in the same login.
      const knowsPassword =
        (await ask('Password: ')) === password || (await ask('Password: ')) === password
      return knowsPassword && (code === null || (await ask('Code: ')) === code)
    }
    const giveUp = async (): Promise<void> => {
      refusesConnections = true
      await connection.reconnect()
      await vi.waitFor(() => expect(connection.getState().status).toBe('reconnection-failed'))
      refusesConnections = false
      prompts = []
      logins = 0
    }
    userAnswers = ['old']
    await connection.connect()

    await giveUp()
    expect(connection.retrySilently()).toBe(true)
    await vi.waitFor(() => expect(connection.getState().status).toBe('connected'))
    expect(prompts).toEqual([])

    await giveUp()
    code = '123456'
    userAnswers = [code]
    expect(connection.retrySilently()).toBe(true)
    await vi.waitFor(() => expect(connection.getState().status).toBe('reconnection-failed'))
    expect(connection.retrySilently()).toBe(false)
    expect({ prompts, logins }).toEqual({ prompts: [], logins: 1 })
    expect(connection.getReusableCredentials()).toEqual({ password: 'old', passphrase: null })

    // Wake or network return still asks, also when it finds a silent redial under way.
    await giveUp()
    expect(connection.retrySilently()).toBe(true)
    expect(connection.retryAfterNetworkReturn()).toBe(true)
    await vi.waitFor(() => expect(connection.getState().status).toBe('connected'))
    expect(prompts).toEqual(['Code:'])

    // A password refused in silence is dropped, so later redials do not wait on it.
    await giveUp()
    password = 'changed'
    expect(connection.retrySilently()).toBe(true)
    await vi.waitFor(() => expect(connection.getState().status).toBe('reconnection-failed'))
    expect(connection.getReusableCredentials()).toBeNull()
    refusesConnections = true
    expect(connection.retryAfterNetworkReturn()).toBe(true)
    expect(connection.getState().status).toBe('connecting')
    expect(connection.isAwaitingCredential()).toBe(false)
    await vi.waitFor(() => expect(connection.getState().status).toBe('reconnection-failed'))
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
})
