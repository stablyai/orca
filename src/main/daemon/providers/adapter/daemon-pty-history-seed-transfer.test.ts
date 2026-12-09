import '../../pty-subprocess/testing/mock-descendant-sweep'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DaemonServer } from '../../server/daemon-server'
import { getDaemonSocketPath } from '../../launch/daemon-spawner'
import type { SubprocessHandle } from '../../sessions/session-subprocess-handle'
import { HistoryReader } from '../../history/restoration/history-reader'
import { HistoryManager } from '../../history/storage/history-manager'
import { adoptSeededSourceHistory } from './daemon-pty-history-seed-source'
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

  it('seeds a new session, adopts durable history beyond 1,000 rows, and discards the source', async () => {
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
    // Write 1,200 lines in two waves with a checkpoint so durable history exceeds the 1,000-row live window.
    const firstWave = Array.from({ length: 700 }, (_, i) => `wave1-line-${i + 1}`).join('\r\n')
    spawned[0].emit(`${firstWave}\r\n`)
    await expect
      .poll(async () => (await adapter!.getBufferSnapshot('old-pty'))?.data ?? '')
      .toContain('wave1-line-700')
    await adapter.shutdown('old-pty', { keepHistory: true })
    await adapter.spawn({ sessionId: 'old-pty', cols: 80, rows: 24 })
    const secondWave = Array.from({ length: 600 }, (_, i) => `wave2-line-${i + 1}`).join('\r\n')
    spawned[1].emit(`${secondWave}\r\nmarker-before-restart\r\n`)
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
    expect(replacement.historySeedAnsi).toContain('marker-before-restart')
    const snapshot = await adapter.getBufferSnapshot('new-pty')
    expect(snapshot?.data).toContain('marker-before-restart')

    // Durable history adopted under new-pty retains rows beyond the 1,000-row live daemon window.
    const reader = new HistoryReader(historyPath)
    const durable = await reader.detectColdRestore('new-pty', { ignoreCleanEnd: true })
    const durableText = `${durable?.scrollbackAnsi ?? ''}${durable?.snapshotAnsi ?? ''}`
    expect(durableText).toContain('wave1-line-1')
    expect(durableText).toContain('marker-before-restart')

    expect(adapter.hasRestorableHistory('old-pty')).toBe(false)
    await expect(
      adapter.spawn({ sessionId: 'old-pty', cols: 80, rows: 24, attachOnly: true })
    ).rejects.toBeInstanceOf(TerminalKilledError)

    // Pre-dispatch failure cleanup removes kept history and tombstones the stopped session.
    await adapter.spawn({ sessionId: 'abandoned-pty', isNewSession: true, cols: 80, rows: 24 })
    spawned[3].emit('abandoned-marker\r\n')
    await expect
      .poll(async () => (await adapter!.getBufferSnapshot('abandoned-pty'))?.data ?? '')
      .toContain('abandoned-marker')
    await adapter.shutdown('abandoned-pty', { keepHistory: true })
    expect(adapter.hasRestorableHistory('abandoned-pty')).toBe(true)

    await adapter.discardKeptHistory('abandoned-pty')
    expect(adapter.hasRestorableHistory('abandoned-pty')).toBe(false)
    await expect(
      adapter.spawn({ sessionId: 'abandoned-pty', cols: 80, rows: 24, attachOnly: true })
    ).rejects.toBeInstanceOf(TerminalKilledError)

    // Rename failure falls back to copying the durable history tree into the target session.
    const mgr = new HistoryManager(historyPath)
    const copied = await adoptSeededSourceHistory(
      historyPath,
      mgr,
      'new-pty',
      'copied-pty',
      async () => {
        throw new Error('EPERM')
      }
    )
    expect(copied).toBe(true)
    const copiedDurable = await reader.detectColdRestore('copied-pty', { ignoreCleanEnd: true })
    expect(`${copiedDurable?.scrollbackAnsi ?? ''}${copiedDurable?.snapshotAnsi ?? ''}`).toContain(
      'wave1-line-1'
    )
    await mgr.dispose()
  })
})
