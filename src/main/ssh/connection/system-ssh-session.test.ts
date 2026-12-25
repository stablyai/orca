import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server, type Socket } from 'node:net'
import { join } from 'node:path'
import { Server as SshServer, utils } from 'ssh2'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import { SshConnection } from './ssh-connection'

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
        socket.destroy()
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
    const ssh = join(scratch, 'ssh')
    writeFileSync(
      ssh,
      '#!/bin/sh\nexec ssh -F /dev/null -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null "$@"\n',
      { mode: 0o700 }
    )
    vi.stubEnv('ORCA_SYSTEM_SSH_PATH', ssh)
    vi.stubEnv('ORCA_SSH_FORCE_SYSTEM_TRANSPORT', '1')
    vi.stubEnv('XDG_RUNTIME_DIR', scratch)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    listener.close()
    for (const socket of sockets) {
      socket.destroy()
    }
    rmSync(scratch, { recursive: true, force: true })
  })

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
})
