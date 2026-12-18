import '../../pty-subprocess/testing/mock-descendant-sweep'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { DaemonPtyAdapter } from '../../providers/adapter/daemon-pty-adapter'
import { getDaemonSocketPath } from '../../launch/daemon-spawner'
import { DaemonServer } from '../daemon-server'

it.each([68, 75, 76])(
  'gracefully signals the attached shell and waits for physical exit on v%i',
  async (protocolVersion) => {
    const dir = mkdtempSync(join(tmpdir(), 'fenced-shell-'))
    const socketPath = getDaemonSocketPath(dir)
    const tokenPath = join(dir, 'test.token')
    const signalled = Promise.withResolvers<string>()
    let exit!: (code: number) => void
    const server = new DaemonServer({
      protocolVersion,
      socketPath,
      tokenPath,
      hostTerminalLedgerDir: join(dir, 'terminals'),
      spawnSubprocess: () => ({
        pid: 999_999_999,
        getForegroundProcess: () => null,
        write() {},
        resize() {},
        onData() {},
        signal() {},
        dispose() {},
        kill: () => signalled.resolve('graceful'),
        forceKill: () => signalled.resolve('forced'),
        terminateOwnedTree: () => 'unavailable',
        onExit(callback) {
          exit = callback
        }
      })
    })
    const adapter = new DaemonPtyAdapter({ socketPath, tokenPath, protocolVersion })
    try {
      await server.start()
      const { id, incarnationId } = await adapter.spawn({ sessionId: 'shell', cols: 80, rows: 24 })
      expect(incarnationId).toBeTruthy()
      let confirmed = false
      const stop = adapter.shutdown(id, {
        immediate: false,
        allowAttachedGracefulShutdown: true,
        validateOwner: () => {},
        expectedIncarnationId: incarnationId,
        onExitConfirmed: () => {
          confirmed = true
        }
      })
      const mode = await Promise.race([signalled.promise, stop.then(() => 'premature')])
      const stillListed = await adapter.listSessions()
      expect(confirmed).toBe(false)
      exit(0)
      await stop
      expect(confirmed).toBe(true)
      expect(mode).toBe('graceful')
      expect(stillListed.some((s) => s.sessionId === id && s.isAlive)).toBe(true)
      expect(adapter.hasPty(id)).toBe(false)
    } finally {
      await adapter.disconnectOnly()
      await server.shutdown()
      rmSync(dir, { recursive: true, force: true })
    }
  }
)
