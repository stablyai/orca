import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'
import type { RemoteCommandChannel } from '../../managed-server/install/remote-install-transport'
import {
  openSshExecChannel,
  type SshSessionChannelHost
} from '../connection/channels/ssh-connection-session-channels'
import { execCommand, sshCommandExitError } from './remote-exec-command'
import {
  REMOTE_COMMAND_DECODER_UNAVAILABLE,
  REMOTE_COMMAND_DECODER_UNAVAILABLE_EXIT
} from './ssh-posix-command-wrapper'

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

it('does not dispatch an uncompressed retry after the connection changes', async () => {
  const disconnected = new Error('Disconnected while the SSH command was opening.')
  const channel = Object.assign(new EventEmitter(), {
    stderr: new EventEmitter(),
    close: () => {}
  })
  let firstAttemptOpened = false
  const conn = {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: execCommand only uses the channel's events and close().
    exec: vi.fn(async () => channel as unknown as RemoteCommandChannel),
    usesSystemSshTransport: () => false
  }
  const result = execCommand(conn, 'start orcad', {
    wrapCommand: false,
    beforeDispatch: () => {
      if (firstAttemptOpened) {
        throw disconnected
      }
    }
  })
  const rejected = expect(result).rejects.toBe(disconnected)
  await vi.waitFor(() => expect(conn.exec).toHaveBeenCalled())
  firstAttemptOpened = true
  channel.stderr.emit('data', Buffer.from(REMOTE_COMMAND_DECODER_UNAVAILABLE))
  channel.emit('close', REMOTE_COMMAND_DECODER_UNAVAILABLE_EXIT)

  await rejected
  expect(conn.exec).toHaveBeenCalledTimes(1)
})

it('does not reopen a refused SSH channel after the connection changes', async () => {
  const disconnected = new Error('Disconnected after the SSH server refused a session.')
  let connected = true
  const exec = vi.fn((_command: string, callback: (error: Error) => void) => {
    callback(new Error('No free channels available'))
  })
  const host: SshSessionChannelHost = {
    target: { id: 'target', label: 'Host', host: 'example.invalid', username: 'user', port: 22 },
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the refused channel uses only client.exec.
    client: () => ({ exec }) as unknown as NonNullable<ReturnType<SshSessionChannelHost['client']>>,
    usesSystemSshTransport: () => false,
    isDisposed: () => false,
    isConnected: () => true,
    systemSshBuildArgsOptions: () => ({}),
    systemCommandChannels: new Set()
  }
  const transport = {
    exec: (command: string, options: Parameters<typeof openSshExecChannel>[2]) =>
      openSshExecChannel(host, command, options),
    usesSystemSshTransport: () => false
  }
  const result = execCommand(transport, 'start orcad', {
    wrapCommand: false,
    beforeDispatch: () => {
      if (!connected) {
        throw disconnected
      }
    }
  })
  connected = false

  await expect(result).rejects.toBe(disconnected)
  expect(exec).toHaveBeenCalledTimes(1)
})
