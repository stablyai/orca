import { once } from 'node:events'
import type { Socket } from 'node:net'
import { expect, it, vi } from 'vitest'
import type { SessionInfo } from '../../protocol/daemon-session-info'
import type * as daemonToken from '../../transport/client/daemon-client-token'
import type * as daemonSocket from '../../transport/client/daemon-client-socket-connect'
import { DaemonPtyAdapter } from './daemon-pty-adapter'

const openedSockets: Socket[] = []

const legacySession: SessionInfo = {
  sessionId: 'fixture-terminal',
  state: 'running',
  shellState: 'ready',
  isAlive: true,
  pid: null,
  cwd: null,
  cols: 80,
  rows: 24,
  createdAt: 0
}

vi.mock('../../transport/client/daemon-client-token', async (importOriginal) => ({
  ...(await importOriginal<typeof daemonToken>()),
  readDaemonClientToken: () => 'fixture'
}))

vi.mock('../../transport/client/daemon-client-socket-connect', async (importOriginal) => ({
  ...(await importOriginal<typeof daemonSocket>()),
  async connectDaemonSocket(): Promise<Socket> {
    const { Socket: FixtureSocketBase } = await import('node:net')
    class FixtureSocket extends FixtureSocketBase {
      override _read(): void {}

      override _write(
        chunk: Buffer,
        _encoding: BufferEncoding,
        done: (error?: Error | null) => void
      ): void {
        const message: unknown = JSON.parse(chunk.toString())
        if (typeof message !== 'object' || message === null || !('type' in message)) {
          done(new Error('Unexpected fixture request'))
          return
        }
        if (message.type === 'hello') {
          this.push('{"ok":true}\n')
        } else if (message.type === 'listSessions' && 'id' in message) {
          this.push(
            `${JSON.stringify({
              id: message.id,
              ok: true,
              payload: { sessions: [legacySession] }
            })}\n`
          )
        } else {
          done(new Error('Unexpected fixture request'))
          return
        }
        done()
      }
    }

    const socket = new FixtureSocket()
    openedSockets.push(socket)
    return socket
  }
}))

it('allows a v23 inventory observation only for the transport that authenticated it', async () => {
  const adapter = new DaemonPtyAdapter({
    socketPath: 'fixture-socket',
    tokenPath: 'fixture-token',
    protocolVersion: 23
  })
  const cancellation = new AbortController()
  try {
    const observe = () => adapter.observeConnectedSessions(cancellation.signal)
    expect(await adapter.listSessions()).toEqual([legacySession])

    const first = observe()
    expect(await first.sessions).toEqual([legacySession])
    expect(first.isCurrent(legacySession)).toBe(true)

    const stream = openedSockets.at(-1)
    if (!stream) {
      throw new Error('Expected the in-memory stream')
    }
    const closed = once(stream, 'close')
    stream.destroy()
    await closed
    expect(first.isCurrent(legacySession)).toBe(false)
    expect(await adapter.listSessions()).toEqual([legacySession])
    expect(first.isCurrent(legacySession)).toBe(false)
    const second = observe()
    expect(await second.sessions).toEqual([legacySession])
    expect(second.isCurrent(legacySession)).toBe(true)
  } finally {
    cancellation.abort()
    adapter.dispose()
  }
})
