import '../../pty-subprocess/testing/mock-descendant-sweep'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DaemonServer } from '../../server/daemon-server'
import { getDaemonSocketPath } from '../../launch/daemon-spawner'
import type { SubprocessHandle } from '../../sessions/session-subprocess-handle'
import { DaemonPtyAdapter } from './daemon-pty-adapter'
import { TerminalKilledError } from './daemon-pty-lifecycle-errors'

function controllableSubprocess(): {
  handle: SubprocessHandle
  emit: (data: string) => void
} {
  let onDataCb: ((data: string) => void) | null = null
  let onExitCb: ((code: number) => void) | null = null
  const exit = (): void => onExitCb?.(0)
  return {
    emit(data: string) {
      onDataCb?.(data)
    },
    handle: {
      pid: 45109,
      getForegroundProcess: () => null,
      write() {},
      resize() {},
      kill: exit,
      terminateOwnedTree: () => 'unavailable' as const,
      forceKill: exit,
      signal() {},
      onData(cb) {
        onDataCb = cb
      },
      onExit(cb) {
        onExitCb = cb
      },
      dispose() {}
    }
  }
}

describe.skipIf(process.platform === 'win32')('historySeedFromSessionId transfer', () => {
  let dir: string | undefined
  let server: DaemonServer | undefined
  let adapter: DaemonPtyAdapter | undefined

  afterEach(async () => {
    adapter?.dispose()
    await server?.shutdown()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('seeds a new session from a stopped session history and discards the source', async () => {
    dir = mkdtempSync(join(tmpdir(), 'sta-24948-'))
    const socketPath = getDaemonSocketPath(dir)
    const tokenPath = join(dir, 'daemon.token')
    const historyPath = join(dir, 'history')
    const spawned: ReturnType<typeof controllableSubprocess>[] = []
    server = new DaemonServer({
      socketPath,
      tokenPath,
      spawnSubprocess: () => {
        const proc = controllableSubprocess()
        spawned.push(proc)
        return proc.handle
      },
      hostTerminalLedgerDir: join(dir, 'terminals')
    })
    await server.start()
    adapter = new DaemonPtyAdapter({ socketPath, tokenPath, historyPath })

    await adapter.spawn({ sessionId: 'old-pty', isNewSession: true, cols: 80, rows: 24 })
    spawned[0].emit('line-001\r\nline-002\r\nmarker-before-restart\r\n')
    await expect
      .poll(async () => (await adapter!.getBufferSnapshot('old-pty'))?.data ?? '')
      .toContain('marker-before-restart')

    await adapter.shutdown('old-pty', { keepHistory: true })
    expect(adapter.hasRestorableHistory('old-pty')).toBe(true)

    const replacement = await adapter.spawn({
      sessionId: 'new-pty',
      isNewSession: true,
      cols: 80,
      rows: 24,
      historySeedFromSessionId: 'old-pty'
    })

    expect(replacement.id).toBe('new-pty')
    expect(replacement.coldRestore).toBeUndefined()
    const snapshot = await adapter.getBufferSnapshot('new-pty')
    expect(snapshot?.data).toContain('line-001')
    expect(snapshot?.data).toContain('marker-before-restart')

    expect(adapter.hasRestorableHistory('old-pty')).toBe(false)
    await expect(
      adapter.spawn({ sessionId: 'old-pty', cols: 80, rows: 24, attachOnly: true })
    ).rejects.toBeInstanceOf(TerminalKilledError)
  })
})
