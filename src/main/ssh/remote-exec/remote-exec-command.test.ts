import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { expect, it, vi } from 'vitest'
import type { RemoteCommandChannel } from '../../managed-server/install/remote-install-transport'
import { execCommand } from './remote-exec-command'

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

it('returns the complete UTF-8 response within its combined stream budget', async () => {
  const transport = {
    usesSystemSshTransport: () => false,
    exec: async () => {
      const stdout = new PassThrough()
      const channel = Object.assign(stdout, {
        stdin: stdout,
        stderr: new PassThrough(),
        close: () => stdout.emit('close', 1)
      })
      setImmediate(() => {
        for (const byte of Buffer.from('豆包')) {
          channel.write(Buffer.from([byte]))
        }
        channel.stderr.write('!')
        channel.emit('close', 0)
      })
      return channel
    }
  }
  await expect(
    execCommand(transport, 'probe', { wrapCommand: false, maxOutputBytes: 7 })
  ).resolves.toBe('豆包')
  await expect(
    execCommand(transport, 'probe', { wrapCommand: false, maxOutputBytes: 6 })
  ).rejects.toThrow('output exceeded its size limit')
})
