import '../../pty-subprocess/testing/mock-descendant-sweep'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate, setTimeout as delay } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DaemonServer } from '../../server/daemon-server'
import { getDaemonSocketPath } from '../../launch/daemon-spawner'
import type { SubprocessHandle } from '../../sessions/session-subprocess-handle'
import { HistoryReader } from '../../history/restoration/history-reader'
import { HistoryManager } from '../../history/storage/history-manager'
import { TerminalHistorySessionWriter } from '../../history/storage/terminal-history-session-writer'
import { getHistorySessionDirName } from '../../history/storage/history-paths'
import { getDeferredSessionTreeRemoval } from '../../history/storage/terminal-history-session-tombstone'
import { TerminalHost } from '../../terminal-host/terminal-host'
import { stopAgentPaneWithOptionalCodexAccountPrep } from '../../../ipc/pty/host-env/codex-restart-runtime'
import { getLocalPtyProvider, setLocalPtyProvider } from '../../../ipc/pty/provider/registry'
import { shutdownProviderAndDetectExit } from '../../../ipc/pty/provider/shutdown-detect'
import { stopAndWaitPtyFromRuntimeController } from '../../../ipc/pty/runtime/kill'
import { makeRuntimePtySpawnTestDeps } from '../../../ipc/pty/runtime/spawn-preflight-test-deps-fixture'
import {
  claimRuntimePaneCreate,
  pendingRuntimePaneCreatesByOwnerKey
} from '../../../ipc/pty/pane/spawn-reservation'
import { TerminalIntentionalStops } from '../../../runtime/terminal/stop/terminal-intentional-stops'
import { adoptSeededSourceHistory } from './daemon-pty-history-seed-source'
import { DaemonPtyAdapter } from './daemon-pty-adapter'
import * as cwdProbe from './daemon-live-sleep-cwd'
import { FinalCheckpointWaitExpiredError, TerminalKilledError } from './daemon-pty-lifecycle-errors'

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
  let dir: string
  let historyPath: string
  let server: DaemonServer
  let adapter: DaemonPtyAdapter
  let spawned: ReturnType<typeof controllableSubprocess>[]

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'sta-24948-'))
    const socketPath = getDaemonSocketPath(dir)
    const tokenPath = join(dir, 'daemon.token')
    historyPath = join(dir, 'history')
    spawned = []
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
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    adapter?.dispose()
    await server?.shutdown()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('seeds a new session, adopts durable history beyond 1,000 rows, and discards the source', async () => {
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
    expect(replacement.historySeeded).toBe(true)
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

  it('saves the newly probed directory when a timed-out checkpoint is retried', async () => {
    await adapter.spawn({ sessionId: 'retry-pty', isNewSession: true, cols: 80, rows: 24 })
    const saveStarted = Promise.withResolvers<void>()
    const unblockSave = Promise.withResolvers<void>()
    const retryProbed = Promise.withResolvers<void>()
    const checkpoint = HistoryManager.prototype.checkpoint
    const savedCwds: (string | null)[] = []
    let cwd = '/first'
    vi.spyOn(cwdProbe, 'readDaemonLiveSleepCwd').mockImplementation(
      async (_client, _id, deadline) => {
        if (deadline === undefined) {
          return null
        }
        if (cwd === '/second') {
          retryProbed.resolve()
        }
        return cwd
      }
    )
    vi.spyOn(HistoryManager.prototype, 'checkpoint').mockImplementation(async function (
      this: HistoryManager,
      id,
      snapshot,
      opts
    ) {
      savedCwds.push(snapshot.cwd)
      if (savedCwds.length === 1) {
        saveStarted.resolve()
        await unblockSave.promise
      }
      return checkpoint.call(this, id, snapshot, opts)
    })

    const first = adapter.shutdown('retry-pty', {
      keepHistory: true,
      deadlineMs: Date.now() + 10_000,
      historySaveTimeoutMs: 250
    })
    const expired = expect(first).rejects.toBeInstanceOf(FinalCheckpointWaitExpiredError)
    try {
      await saveStarted.promise
      await expired
      cwd = '/second'
      const retry = adapter.shutdown('retry-pty', {
        keepHistory: true,
        deadlineMs: Date.now() + 10_000,
        historySaveTimeoutMs: 2_000
      })
      await retryProbed.promise
      await setImmediate()
      unblockSave.resolve()
      await retry
      expect(savedCwds).toEqual(['/first', '/second'])
    } finally {
      unblockSave.resolve()
    }
  })

  const paneOwner = 'test pane with a restarting terminal'

  async function replaceAgentPane() {
    const originalProvider = getLocalPtyProvider()
    setLocalPtyProvider(adapter)
    const deps = { ...makeRuntimePtySpawnTestDeps(), shutdownProviderAndDetectExit }
    try {
      const result = await stopAgentPaneWithOptionalCodexAccountPrep({
        ptyController: {
          write: () => true,
          kill: () => true,
          getForegroundProcess: (id) => adapter.getForegroundProcess(id),
          claimStablePaneCreate: () => claimRuntimePaneCreate(paneOwner),
          stopAndWait: (id, opts) => stopAndWaitPtyFromRuntimeController(deps, id, opts)
        },
        useCodexAccountPrep: false,
        intentionalPtyStops: new TerminalIntentionalStops(),
        pty: { ptyId: 'old-pty', worktreeId: 'test-worktree' },
        tabId: 'tab',
        leafId: 'leaf',
        paneKey: 'pane',
        providerSession: null,
        command: undefined,
        checkBeforeStop: () => null
      })
      try {
        if (result.ok) {
          await adapter.spawn({
            sessionId: 'new-pty',
            isNewSession: true,
            cols: 80,
            rows: 24,
            ...(result.historyKept ? { historySeedFromSessionId: 'old-pty' } : {})
          })
        }
        return result.ok
      } finally {
        result.release()
      }
    } finally {
      setLocalPtyProvider(originalProvider)
    }
  }

  it('releases the pane and replaces the terminal while an old tracked history write is stalled', async () => {
    await adapter.spawn({ sessionId: 'old-pty', isNewSession: true, cols: 80, rows: 24 })
    const writeStarted = Promise.withResolvers<void>()
    const unblockWrite = Promise.withResolvers<void>()
    const checkpoint = TerminalHistorySessionWriter.prototype.checkpoint
    vi.spyOn(TerminalHistorySessionWriter.prototype, 'checkpoint').mockImplementation(
      async function (this: TerminalHistorySessionWriter, snapshot, opts) {
        writeStarted.resolve()
        await unblockWrite.promise
        return checkpoint.call(this, snapshot, opts)
      }
    )
    const replacement = replaceAgentPane()
    try {
      await writeStarted.promise
      expect(pendingRuntimePaneCreatesByOwnerKey.has(paneOwner)).toBe(true)
      expect(adapter.hasPty('old-pty')).toBe(true)
      await expect
        .poll(
          () => adapter.hasPty('new-pty') && !pendingRuntimePaneCreatesByOwnerKey.has(paneOwner),
          { timeout: 6_500 }
        )
        .toBe(true)
      await expect(replacement).resolves.toBe(true)
      expect(adapter.hasPty('old-pty')).toBe(false)
      expect(await new HistoryReader(historyPath).detectColdRestore('old-pty')).toBeNull()
      const pendingRemoval = getDeferredSessionTreeRemoval(historyPath, 'old-pty')
      expect(pendingRemoval).toBeDefined()
      const oldHistory = join(historyPath, getHistorySessionDirName('old-pty'))
      await expect.poll(() => existsSync(oldHistory)).toBe(false)
      unblockWrite.resolve()
      await pendingRemoval
      expect(existsSync(oldHistory)).toBe(false)
      expect(adapter.hasPty('new-pty')).toBe(true)
    } finally {
      unblockWrite.resolve()
      await replacement
    }
  })

  it('keeps a committed restart save when the kill replies after the save budget expires', async () => {
    await adapter.spawn({ sessionId: 'old-pty', isNewSession: true, cols: 80, rows: 24 })
    spawned[0].emit('committed scrollback\r\n')
    await expect
      .poll(async () => (await adapter.getBufferSnapshot('old-pty'))?.data)
      .toContain('committed scrollback')
    const now = Date.now
    let elapsedDuringSave = 0
    vi.spyOn(Date, 'now').mockImplementation(() => now() + elapsedDuringSave)
    const checkpoint = TerminalHistorySessionWriter.prototype.checkpoint
    vi.spyOn(TerminalHistorySessionWriter.prototype, 'checkpoint').mockImplementation(
      async function (this: TerminalHistorySessionWriter, snapshot, opts) {
        const result = await checkpoint.call(this, snapshot, opts)
        elapsedDuringSave = 4_999
        return result
      }
    )
    const kill = TerminalHost.prototype.kill
    vi.spyOn(TerminalHost.prototype, 'kill').mockImplementation(async function (
      this: TerminalHost,
      id,
      opts
    ) {
      // ast-grep-ignore: test-no-real-time-wait -- Inject a kill reply delayed past the old 1 ms timeout.
      await delay(50)
      return kill.call(this, id, opts)
    })
    await expect(replaceAgentPane()).resolves.toBe(true)
    expect((await adapter.getBufferSnapshot('new-pty'))?.data).toContain('committed scrollback')
  })

  it('keeps regular Sleep saves on the shared checkpoint schedule', async () => {
    await adapter.spawn({ sessionId: 'sleep-a', isNewSession: true, cols: 80, rows: 24 })
    await adapter.spawn({ sessionId: 'sleep-b', isNewSession: true, cols: 80, rows: 24 })
    const writing = Promise.withResolvers<void>()
    const unblocked = Promise.withResolvers<void>()
    const checkpoint = HistoryManager.prototype.checkpoint
    vi.spyOn(HistoryManager.prototype, 'checkpoint').mockImplementation(async function (
      this: HistoryManager,
      id,
      snapshot,
      opts
    ) {
      if (id === 'sleep-a') {
        writing.resolve()
        await unblocked.promise
      }
      return checkpoint.call(this, id, snapshot, opts)
    })
    const first = adapter.shutdown('sleep-a', { keepHistory: true })
    try {
      await writing.promise
      const second = adapter.shutdown('sleep-b', {
        keepHistory: true,
        deadlineMs: Date.now() + 250
      })
      await expect(second).rejects.toBeInstanceOf(FinalCheckpointWaitExpiredError)
      expect(adapter.hasPty('sleep-b')).toBe(true)
    } finally {
      unblocked.resolve()
      await first
      if (adapter.hasPty('sleep-b')) {
        await adapter.shutdown('sleep-b', { keepHistory: true })
      }
    }
  })
})
