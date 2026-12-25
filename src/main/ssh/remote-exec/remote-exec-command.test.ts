import { spawn } from 'node:child_process'
import { generateKeyPairSync } from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import ssh2 from 'ssh2'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { RemoteCommandChannel } from '../../managed-server/install/remote-install-transport'
import {
  openSshExecChannel,
  type SshSessionChannelHost
} from '../connection/channels/ssh-connection-session-channels'
import type { SshExecOptions } from '../connection/ssh-exec-options'
import { execCommand, sshCommandExitError } from './remote-exec-command'

it('keeps UTF-8 characters that SSH packets split', async () => {
  const channel = Object.assign(new EventEmitter(), {
    stderr: new EventEmitter(),
    close: vi.fn()
  })
  const conn = {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: execCommand only uses the channel's events and close().
    exec: vi.fn(async () => channel as unknown as RemoteCommandChannel),
    usesSystemSshTransport: () => false
  }
  const result = execCommand(conn, 'cat record.json', { wrapCommand: false })
  await vi.waitFor(() => expect(conn.exec).toHaveBeenCalled())
  for (const byte of Buffer.from('{"dir":"/tmp/工作区"}')) {
    channel.emit('data', Buffer.from([byte]))
  }
  for (const byte of Buffer.from('Résumé 🌊')) {
    channel.stderr.emit('data', Buffer.from([byte]))
  }
  channel.emit('close', 1)

  await expect(result).rejects.toMatchObject({
    exitCode: 1,
    stdout: '{"dir":"/tmp/工作区"}',
    message: 'Command "cat record.json" failed (exit 1): Résumé 🌊\n{"dir":"/tmp/工作区"}'
  })
})

it('quotes a long command by its start and length so the host output stays readable', () => {
  const launch = `orcad_guard() { ${'x'.repeat(28_000)}; }`
  const error = sshCommandExitError(launch, 1, 'ORCAD_LAUNCH_BLOCKED\n')
  expect(error.message.length).toBeLessThan(500)
  expect(error.message).toBe(
    `Command "${launch.slice(0, 300)}... (${launch.length} characters)" failed (exit 1): ORCAD_LAUNCH_BLOCKED`
  )
  expect(error.stdout).toBe('ORCAD_LAUNCH_BLOCKED\n')
  expect(sshCommandExitError('cat record.json', 2, '').message).toBe(
    'Command "cat record.json" failed (exit 2): '
  )
})

it.skipIf(process.platform === 'win32')(
  'reruns once through the exec-request wrapper when a login rc file eats the streamed script',
  async () => {
    const execRequests: string[] = []
    // ssh2's own ed25519 generator sometimes writes a key it cannot parse.
    const { privateKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' }
    })
    const server = new ssh2.Server({ hostKeys: [privateKey] }, (connection) => {
      connection.on('authentication', (auth) => auth.accept())
      connection.on('session', (session) => {
        session().on('exec', (accept, _reject, { command }) => {
          execRequests.push(command)
          const remote = accept()
          const shell = spawn('/bin/sh', ['-c', command])
          let rcConsumedByte = false
          remote.on('data', (chunk: Buffer) => {
            shell.stdin.write(rcConsumedByte ? chunk : chunk.subarray(1))
            rcConsumedByte = true
          })
          remote.on('end', () => shell.stdin.end())
          shell.stdout.pipe(remote, { end: false })
          shell.stderr.pipe(remote.stderr, { end: false })
          shell.on('close', (code) => {
            remote.exit(code ?? 1)
            remote.end()
          })
        })
      })
    })
    const client = new ssh2.Client()
    onTestFinished(() => {
      client.end()
      server.close()
    })
    await once(server.listen(0, '127.0.0.1'), 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') {
      throw new Error('Expected an SSH server port')
    }
    await once(client.connect({ host: '127.0.0.1', port: address.port, username: 'test' }), 'ready')
    const host: SshSessionChannelHost = {
      target: { id: 'rc', label: 'rc', host: '127.0.0.1', port: address.port, username: 'test' },
      client: () => client,
      usesSystemSshTransport: () => false,
      isConnected: () => true,
      isDisposed: () => false,
      systemSshBuildArgsOptions: () => ({}),
      systemCommandChannels: new Set()
    }
    const conn = {
      exec: (command: string) => openSshExecChannel(host, command),
      execWithClosedStdin: (command: string, options?: SshExecOptions) =>
        openSshExecChannel(host, command, { ...options, closeStdin: true }),
      usesSystemSshTransport: () => false
    }

    await expect(
      execCommand(conn, `# ${'x'.repeat(20_000)}\nprintf ran`, { timeoutMs: 10_000 })
    ).resolves.toBe('ran')
    expect(execRequests).toHaveLength(2)
    expect(execRequests[0]).toContain('orca-ssh-stdin-exec')
    expect(execRequests[1]).not.toContain('orca-ssh-stdin-exec')
  }
)
