import '../../pty-subprocess/testing/mock-descendant-sweep'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { DaemonServer } from '../../server/daemon-server'
import { getDaemonSocketPath } from '../../launch/daemon-spawner'
import type { SubprocessHandle } from '../../sessions/session-subprocess-handle'
import { DaemonPtyAdapter } from './daemon-pty-adapter'

function controllableSubprocess(): {
  handle: SubprocessHandle
  emit: (data: string) => void
  isPaused: () => boolean
} {
  let paused = false
  let onDataCb: ((data: string) => void) | null = null
  let onExitCb: ((code: number) => void) | null = null
  const exit = (): void => onExitCb?.(0)
  return {
    emit(data: string) {
      onDataCb?.(data)
    },
    isPaused: () => paused,
    handle: {
      pid: 45109,
      getForegroundProcess: () => null,
      write() {},
      resize() {},
      pause: () => (paused = true),
      resume: () => (paused = false),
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

describe.skipIf(process.platform === 'win32')('historySeed in-memory transfer', () => {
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

  it('seeds a new session from an in-memory buffer snapshot and deletes the old session history', async () => {
    dir = mkdtempSync(join(tmpdir(), 'sta-24948-seed-'))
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
    const lines = Array.from({ length: 50 }, (_, i) => `MARKER-${i + 1}`).join('\r\n')
    spawned[0].emit(`${lines}\r\n`)
    await expect
      .poll(async () => (await adapter!.getBufferSnapshot('old-pty'))?.data ?? '')
      .toContain('MARKER-50')

    const captured = await adapter.getBufferSnapshot('old-pty', { scrollbackRows: 1000 })
    expect(captured).not.toBeNull()

    await adapter.shutdown('old-pty', {})

    const replacement = await adapter.spawn({
      sessionId: 'new-pty',
      isNewSession: true,
      cols: 80,
      rows: 24,
      historySeed: {
        data: captured!.data,
        scrollbackAnsi: captured!.scrollbackAnsi,
        alternateScreen: captured!.alternateScreen,
        cols: captured!.cols,
        rows: captured!.rows
      }
    })

    expect(replacement.id).toBe('new-pty')
    expect(replacement.coldRestore).toBeUndefined()
    expect(replacement.historySeeded).toBe(true)

    const newSnapshot = await adapter.getBufferSnapshot('new-pty', { scrollbackRows: 1000 })
    expect(newSnapshot?.data).toContain('MARKER-50')
    expect(adapter.hasRestorableHistory('old-pty')).toBe(false)

    // Omitting sessionId + isNewSession still seeds the minted session, and alt-screen with no normal buffer skips seeding.
    const minted = await adapter.spawn({
      cols: 80,
      rows: 24,
      historySeed: { data: captured!.data, cols: captured!.cols, rows: captured!.rows }
    })
    expect(minted.historySeeded).toBe(true)
    expect((await adapter.getBufferSnapshot(minted.id, { scrollbackRows: 1000 }))?.data).toContain(
      'MARKER-50'
    )

    const emptyAlt = await adapter.spawn({
      sessionId: 'alt-empty-pty',
      isNewSession: true,
      cols: 80,
      rows: 24,
      historySeed: {
        data: '\x1b[0m\x1b[?1049hALT-ONLY',
        scrollbackAnsi: '',
        alternateScreen: true,
        cols: 80,
        rows: 24
      }
    })
    expect(emptyAlt.historySeeded).toBeUndefined()
  })

  it('opens the workspace shell history again when a slept session wakes under its old id', async () => {
    dir = mkdtempSync(join(tmpdir(), 'orca-wake-history-'))
    const socketPath = getDaemonSocketPath(dir)
    const tokenPath = join(dir, 'daemon.token')
    const shells: (string | undefined)[] = []
    server = new DaemonServer({
      socketPath,
      tokenPath,
      spawnSubprocess: ({ env }) => {
        shells.push(env?.HISTFILE)
        return controllableSubprocess().handle
      },
      hostTerminalLedgerDir: join(dir, 'terminals')
    })
    await server.start()
    adapter = new DaemonPtyAdapter({ socketPath, tokenPath, historyPath: join(dir, 'history') })
    const pane = {
      sessionId: 'pane',
      worktreeId: 'repo::/work/feature',
      historyIsolationEnabled: true,
      env: { SHELL: '/bin/bash' },
      cols: 80,
      rows: 24
    }
    await adapter.spawn({ ...pane, isNewSession: true })
    await adapter.shutdown('pane', { keepHistory: true, immediate: true })
    expect((await adapter.spawn(pane)).isReattach).toBeUndefined()

    const historyFolder = join(
      getAppEnvironment().getPath('userData'),
      'terminal-history/34f2da5b25eaae22'
    )
    const workspaceHistory = join(historyFolder, 'bash_history')
    expect(shells).toEqual([workspaceHistory, workspaceHistory])

    // Attaching to the running shell prepares nothing on disk.
    rmSync(historyFolder, { recursive: true })
    expect((await adapter.spawn(pane)).isReattach).toBe(true)
    expect(existsSync(historyFolder)).toBe(false)
  })

  it('restores output printed just before the daemon was restarted', async () => {
    dir = mkdtempSync(join(tmpdir(), 'orca-restart-history-'))
    const socketPath = getDaemonSocketPath(dir)
    const tokenPath = join(dir, 'daemon.token')
    const historyPath = join(dir, 'history')
    const spawned: ReturnType<typeof controllableSubprocess>[] = []
    const startServer = async (): Promise<DaemonServer> => {
      const started = new DaemonServer({
        socketPath,
        tokenPath,
        spawnSubprocess: () => {
          const proc = controllableSubprocess()
          spawned.push(proc)
          return proc.handle
        }
      })
      await started.start()
      return started
    }
    server = await startServer()
    adapter = new DaemonPtyAdapter({ socketPath, tokenPath, historyPath })
    await adapter.spawn({ sessionId: 'pane', isNewSession: true, cols: 80, rows: 24 })
    spawned[0].emit('NEWEST-ROW\r\n')

    adapter.pauseProducer('pane')
    await adapter.holdAndSaveForRestart()
    // The window catching up must not let out output that the save lacks.
    adapter.resumeProducer('pane')
    await adapter.listProcesses()
    expect(spawned[0].isPaused()).toBe(true)
    await server.shutdown()
    adapter.retireForRestart()
    server = await startServer()
    adapter = new DaemonPtyAdapter({ socketPath, tokenPath, historyPath })

    const restored = await adapter.spawn({ sessionId: 'pane', cols: 80, rows: 24 })
    expect(restored.coldRestore?.scrollback).toContain('NEWEST-ROW')
  })
})
