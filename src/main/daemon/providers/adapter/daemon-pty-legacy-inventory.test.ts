import { once } from 'node:events'
import type { Socket } from 'node:net'
import { expect, it, vi } from 'vitest'
import type { SessionInfo } from '../../protocol/daemon-session-info'
import type * as daemonToken from '../../transport/client/daemon-client-token'
import type * as daemonSocket from '../../transport/client/daemon-client-socket-connect'
import { DaemonPtyAdapter } from './daemon-pty-adapter'

const openedSockets: Socket[] = []
let supportsWatch = true
let emptyInventory = false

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
        } else if (message.type === 'stopInventoryExitWatch') {
          // Fire-and-forget cleanup.
        } else if (message.type === 'listSessions' && 'id' in message) {
          this.push(
            `${JSON.stringify({
              id: message.id,
              ok: true,
              payload: {
                sessions: emptyInventory ? [] : [legacySession],
                ...(supportsWatch &&
                'payload' in message &&
                message.payload &&
                typeof message.payload === 'object' &&
                'exitWatchId' in message.payload
                  ? { exitWatchId: message.payload.exitWatchId }
                  : {})
              }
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

it.each([true, false])(
  'v23 inventory is current only with an explicit exit watch ack (%s) on its authenticated transport',
  async (supported) => {
    supportsWatch = supported
    emptyInventory = false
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
      expect(first.isActive()).toBe(supported)
      expect(first.isCurrent(legacySession)).toBe(supported)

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
      expect(second.isCurrent(legacySession)).toBe(supported)
      emptyInventory = true
      const empty = observe()
      expect(await empty.sessions).toEqual([])
      expect(empty.isActive()).toBe(supported)
      empty.dispose()
      expect(empty.isActive()).toBe(false)
    } finally {
      cancellation.abort()
      adapter.dispose()
    }
  }
)
