import { EventEmitter, once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server, type Socket } from 'node:net'
import { join } from 'node:path'
import { Server as SshServer, utils } from 'ssh2'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SshTarget } from '#shared/remote-runtime/ssh/ssh-types'
import { SshConnection } from './ssh-connection'
import type * as SshConnectionTiming from './ssh-connection-timing'

vi.mock('./ssh-connection-timing', async (importOriginal) => ({
  ...(await importOriginal<typeof SshConnectionTiming>()),
  RECONNECT_BACKOFF_MS: Array(9).fill(1)
}))

const SSH = 'ssh -F /dev/null -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null "$@"'

// Catches a race that costs a security key PIN per command: a lost login's late exit deleting its successor's socket.
describe.runIf(process.platform !== 'win32')('commands after a lost connection', () => {
  let scratch: string
  let listener: Server
  let target: SshTarget
  let sockets: Socket[]
  let refusesNext: boolean
  /** What the host does with the next commands, in order; then it answers. */
  let replies: ('answer' | 'keep running' | 'fail')[]
  let logins: number

  beforeEach(async () => {
    // macOS's own temp directory is too long for a control socket.
    scratch = mkdtempSync('/tmp/orca-ssh-session-')
    sockets = []
    refusesNext = false
    replies = []
    logins = 0
    const host = new SshServer(
      { hostKeys: [utils.generateKeyPairSync('ecdsa', { bits: 256 }).private] },
      (client) => {
        logins += 1
        client.on('error', () => {})
        client.on('authentication', (ctx) => ctx.accept())
        client.on('session', (acceptSession) => {
          acceptSession().on('exec', (accept) => {
            const reply = replies.shift() ?? 'answer'
            const channel = accept()
            if (reply !== 'keep running') {
              channel.write('ORCA-SYSTEM-SSH-OK\n')
              channel.exit(reply === 'answer' ? 0 : 1)
              channel.end()
            }
          })
        })
      }
    )
    listener = createServer((socket) => {
      if (refusesNext) {
        refusesNext = false
        // Reset any earlier and ssh may report a failed connect, which gets no second try.
        socket.once('data', () => socket.resetAndDestroy())
        return
      }
      sockets.push(socket)
      host.injectSocket(socket)
    })
    listener.listen(0, '127.0.0.1')
    await once(listener, 'listening')
    const address = listener.address()
    if (!address || typeof address === 'string') {
      throw new Error('host has no port')
    }
    target = {
      id: 'box',
      label: 'box',
      source: 'manual',
      host: '127.0.0.1',
      port: address.port,
      username: 'dev'
    }
    installSsh()
    vi.stubEnv('ORCA_SYSTEM_SSH_PATH', join(scratch, 'ssh'))
    vi.stubEnv('ORCA_SSH_FORCE_SYSTEM_TRANSPORT', '1')
    vi.stubEnv('XDG_RUNTIME_DIR', scratch)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    listener.close()
    for (const socket of sockets) {
      socket.destroy()
    }
    rmSync(scratch, { recursive: true, force: true })
  })

  /** Real OpenSSH, which runs `whenSharing` first if it is asked to share its login. */
  function installSsh(whenSharing = ':'): void {
    writeFileSync(
      join(scratch, 'ssh'),
      `#!/bin/sh\ncase "$*" in *ControlMaster=auto*) ${whenSharing} ;; esac\nexec ${SSH}\n`,
      { mode: 0o700 }
    )
  }

  async function connect(): Promise<SshConnection> {
    const connection = new SshConnection(target, { onStateChange: () => {} })
    await connection.connect()
    return connection
  }

  async function runTwoCommands(connection: SshConnection): Promise<void> {
    for (const command of ['first', 'second']) {
      const channel = await connection.exec(command)
      channel.resume()
      await once(channel, 'close')
    }
  }

  it('share the login that replaced a broken one', async () => {
    replies = ['answer', 'keep running', 'fail']
    const before = await connect()
    const running = await before.exec('tail -f log')
    running.resume()
    await vi.waitFor(() => expect(replies).toEqual(['fail']), { timeout: 10_000 })
    const after = await connect()
    const oldLoginEnded = once(running, 'close')
    sockets[0].destroy()
    await oldLoginEnded

    await runTwoCommands(after)
    expect(logins).toBe(2)
    await Promise.all([before.disconnect(), after.disconnect()])
  })

  it('share one login when the network cut off the first try', async () => {
    refusesNext = true
    const connection = await connect()

    await runTwoCommands(connection)
    expect(logins).toBe(1)
    await connection.disconnect()
  })

  it('run without a shared login if sharing hangs', async () => {
    installSsh(`${SSH} && exec sleep 60; exit`)
    refusesNext = true
    replies = ['answer', 'answer']
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const connecting = connect().catch(connect)
    for (const left of [1, 0]) {
      await vi.waitFor(() => expect(replies).toHaveLength(left), { timeout: 10_000 })
      await vi.advanceTimersByTimeAsync(30_000)
    }
    const connection = await connecting
    vi.useRealTimers()

    await runTwoCommands(connection)
    // Two that hung, the retry, and one per command.
    expect(logins).toBe(5)
    await connection.disconnect()
  })

  it('run without a shared login if ssh fails to share it and gives no reason', async () => {
    installSsh('exit 255')
    const connection = await connect()

    await runTwoCommands(connection)
    expect(logins).toBe(3)
    await connection.disconnect()
  })
})

// Catches an account lockout: a jump host's refused logins look like a lost network, which a redial repeats.
describe.runIf(process.platform !== 'win32')('a silent redial', () => {
  it.each([
    { method: 'password' as const, expectedLogins: 1 },
    // The second reads the refusal, which ssh hides while it shares a login.
    { method: 'publickey' as const, expectedLogins: 2 }
  ])('stops after a jump host refuses $method', async ({ method, expectedLogins }) => {
    const scratch = mkdtempSync('/tmp/orca-ssh-session-')
    const config = join(scratch, 'config')
    const identityFile = method === 'publickey' ? join(scratch, 'key') : 'none'
    if (method === 'publickey') {
      writeFileSync(identityFile, utils.generateKeyPairSync('ed25519').private, { mode: 0o600 })
    }
    writeFileSync(
      config,
      `StrictHostKeyChecking no\nUserKnownHostsFile /dev/null\nIdentityFile ${identityFile}\nIdentityAgent none\n`
    )
    writeFileSync(join(scratch, 'ssh'), `#!/bin/sh\nexec /usr/bin/ssh -F ${config} "$@"\n`, {
      mode: 0o700
    })
    vi.stubEnv('ORCA_SYSTEM_SSH_PATH', join(scratch, 'ssh'))
    vi.stubEnv('XDG_RUNTIME_DIR', scratch)

    let isDown = true
    let logins = 0
    const jumpHost = new SshServer(
      { hostKeys: [utils.generateKeyPairSync('ecdsa', { bits: 256 }).private] },
      (client) => {
        logins += 1
        client.on('error', () => {})
        client.on('authentication', (ctx) => ctx.reject([method]))
      }
    )
    const listener = createServer((socket) => {
      if (isDown) {
        socket.destroy()
        return
      }
      jumpHost.injectSocket(socket)
    })
    listener.listen(0, '127.0.0.1')
    await once(listener, 'listening')
    const address = listener.address()
    if (!address || typeof address === 'string') {
      throw new Error('jump host has no port')
    }
    const onCredentialRequest = vi.fn(async () => null)
    const states = new EventEmitter()
    const connection = new SshConnection(
      {
        id: 'behind-jump',
        label: 'behind-jump',
        source: 'manual',
        host: '127.0.0.1',
        port: 9,
        username: 'dev',
        jumpHost: `dev@127.0.0.1:${address.port}`
      },
      { onStateChange: (_targetId, { status }) => states.emit(status), onCredentialRequest }
    )
    try {
      const gaveUp = once(states, 'reconnection-failed')
      await connection.reconnect()
      await gaveUp

      isDown = false
      const gaveUpAgain = once(states, 'reconnection-failed')
      expect(connection.retrySilently()).toBe(true)
      await gaveUpAgain
      expect(logins).toBe(expectedLogins)
      expect(onCredentialRequest).not.toHaveBeenCalled()
      expect(connection.retrySilently()).toBe(false)
    } finally {
      await connection.disconnect()
      listener.close()
      vi.unstubAllEnvs()
      rmSync(scratch, { recursive: true, force: true })
    }
  })
})
