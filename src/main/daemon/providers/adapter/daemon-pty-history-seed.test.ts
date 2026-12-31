import '../../pty-subprocess/testing/mock-descendant-sweep'
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as WindowsRetryFileOperations from '#shared/file-write/windows-retry-file-operations'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { HistoryReader } from '../../history/restoration/history-reader'
import { getHistorySessionDirName } from '../../history/storage/history-paths'
import { encodeLogBatch, encodeLogHeader } from '../../history/storage/terminal-history-log'
import { DaemonServer } from '../../server/daemon-server'
import { getDaemonSocketPath } from '../../launch/daemon-spawner'
import type { SubprocessHandle } from '../../sessions/session-subprocess-handle'
import { DaemonPtyAdapter } from './daemon-pty-adapter'
import { DaemonPtySessionProbes } from './daemon-pty-session-probes'

const failingRename = vi.hoisted((): { endsWith: string | null } => ({ endsWith: null }))
const releaseLock = vi.hoisted((): { run: (() => void) | null } => ({ run: null }))
vi.mock('#shared/file-write/windows-retry-file-operations', async (original) => {
  const actual = await original<typeof WindowsRetryFileOperations>()
  const rename: typeof actual.renameFileWithWindowsRetryAsync = async (from, to, ...rest) => {
    if (failingRename.endsWith && to.endsWith(failingRename.endsWith)) {
      throw Object.assign(new Error('EPERM'), { code: 'EPERM' })
    }
    return actual.renameFileWithWindowsRetryAsync(from, to, ...rest)
  }
  const retry: typeof actual.retryWindowsFileOperationAsync = (operation) =>
    operation().catch((error: unknown) => {
      if (!releaseLock.run) {
        throw error
      }
      releaseLock.run()
      return operation()
    })
  return {
    ...actual,
    renameFileWithWindowsRetryAsync: rename,
    retryWindowsFileOperationAsync: retry
  }
})

function controllableSubprocess(): {
  handle: SubprocessHandle
  emit: (data: string) => void
  end: () => void
} {
  let onDataCb: ((data: string) => void) | null = null
  let onExitCb: ((code: number) => void) | null = null
  const exit = (): void => onExitCb?.(0)
  return {
    emit(data: string) {
      onDataCb?.(data)
    },
    end: exit,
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

describe.skipIf(process.platform === 'win32')('historySeed in-memory transfer', () => {
  let dir: string | undefined
  let server: DaemonServer | undefined
  let adapter: DaemonPtyAdapter | undefined

  afterEach(async () => {
    vi.restoreAllMocks()
    releaseLock.run = null
    adapter?.dispose()
    await server?.shutdown()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  /** Every restart also ends the terminal host, as a crash or a computer restart does. */
  function restartableHost(version: { protocolVersion?: number } = {}) {
    const root = mkdtempSync(join(tmpdir(), 'orca-history-restart-'))
    dir = root
    const historyPath = join(root, 'history')
    let shell = controllableSubprocess()
    let started = 0
    let runs = 0
    let openApp = (): DaemonPtyAdapter => adapter!
    const restart = async (): Promise<DaemonPtyAdapter> => {
      adapter?.dispose()
      await server?.shutdown()
      const runDir = join(root, String(++runs))
      mkdirSync(runDir)
      const socketPath = getDaemonSocketPath(runDir)
      const tokenPath = join(runDir, 'daemon.token')
      server = new DaemonServer({
        ...version,
        socketPath,
        tokenPath,
        spawnSubprocess: () => {
          started += 1
          return (shell = controllableSubprocess()).handle
        },
        hostTerminalLedgerDir: join(runDir, 'terminals')
      })
      await server.start()
      openApp = () =>
        (adapter = new DaemonPtyAdapter({ ...version, socketPath, tokenPath, historyPath }))
      return openApp()
    }
    const pausePane = async ({ endsLate = false } = {}): Promise<void> => {
      if (endsLate) {
        shell.handle.kill = () => {}
      }
      await adapter!.shutdown('pane', { keepHistory: true, immediate: !endsLate })
    }
    const printAndSleep = async (text: string): Promise<void> => {
      shell.emit(`${text}\r\n`)
      await expect
        .poll(async () => (await adapter!.getBufferSnapshot('pane'))?.data ?? '')
        .toContain(text)
      await pausePane()
    }
    /** The app dies; the terminal host and its shells live on. */
    const crashApp = (): DaemonPtyAdapter => {
      adapter!.retireForRestart()
      return openApp()
    }
    return {
      restart,
      crashApp,
      print: (text: string) => shell.emit(text),
      endShell: () => shell.end(),
      shellCount: () => started,
      pausePane,
      printAndSleep,
      historyPath
    }
  }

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

  it.each([
    ['', undefined, 2],
    // It starts an empty shell first and replaces it.
    [' on a terminal host without attach-only', 30, 3]
  ])(
    'keeps every old row when a slept shell ends while its pane wakes%s',
    async (_, protocolVersion, shells) => {
      const { restart, print, pausePane, endShell, shellCount, historyPath } = restartableHost({
        protocolVersion
      })
      const pane = { sessionId: 'pane', cols: 80, rows: 24 }
      const app = await restart()
      await app.spawn({ ...pane, isNewSession: true })
      const rows = Array.from({ length: 1500 }, (_row, i) => `ROW-${i}-`)
      print(rows.map((row) => `${row}\r\n`).join(''))
      await pausePane({ endsLate: true })

      const ask = DaemonPtySessionProbes.prototype.getAppliedSize
      vi.spyOn(DaemonPtySessionProbes.prototype, 'getAppliedSize').mockImplementationOnce(
        async function (this: DaemonPtySessionProbes, id) {
          const size = await ask.call(this, id)
          endShell()
          return size
        }
      )
      const woken = await app.spawn(pane)
      expect(woken.isReattach).toBeUndefined()
      expect(woken.coldRestore?.scrollback.match(/ROW-\d+-/g)).toEqual(rows)
      expect(shellCount()).toBe(shells)

      print('AFTER-WAKE\r\n')
      await pausePane()
      const saved = await new HistoryReader(historyPath).detectColdRestore('pane')
      expect(saved?.snapshotAnsi.match(/ROW-\d+-|AFTER-WAKE/g)).toEqual([...rows, 'AFTER-WAKE'])
    }
  )

  it('saves old and new output after a slept pane with damaged files wakes, and keeps the shell while it cannot', async () => {
    dir = mkdtempSync(join(tmpdir(), 'orca-damaged-wake-'))
    const socketPath = getDaemonSocketPath(dir)
    const tokenPath = join(dir, 'daemon.token')
    const historyPath = join(dir, 'history')
    const shells: ReturnType<typeof controllableSubprocess>[] = []
    server = new DaemonServer({
      socketPath,
      tokenPath,
      spawnSubprocess: () => {
        shells.push(controllableSubprocess())
        return shells.at(-1)!.handle
      },
      hostTerminalLedgerDir: join(dir, 'terminals')
    })
    await server.start()
    adapter = new DaemonPtyAdapter({ socketPath, tokenPath, historyPath })
    const pane = { sessionId: 'pane', cols: 80, rows: 24 }
    const printAndSleep = async (text: string): Promise<string> => {
      shells.at(-1)!.emit(`${text}\r\n`)
      await expect
        .poll(async () => (await adapter!.getBufferSnapshot('pane'))?.data ?? '')
        .toContain(text)
      await adapter!.shutdown('pane', { keepHistory: true, immediate: true })
      return JSON.stringify(await new HistoryReader(historyPath).detectColdRestoreState('pane'))
    }
    const files = join(historyPath, getHistorySessionDirName('pane'))
    await adapter.spawn({ ...pane, isNewSession: true })
    // More rows than the daemon keeps itself.
    shells[0].emit(Array.from({ length: 3000 }, (_, i) => `ROW-${i}-\r\n`).join(''))
    await printAndSleep('FIRST-OUTPUT')
    writeFileSync(join(files, 'checkpoint.json'), '{"bad')

    await adapter.spawn(pane)
    const replaced = await printAndSleep('SECOND-OUTPUT')
    expect(replaced).toMatch(/ROW-0-.*ROW-2999-.*FIRST-OUTPUT.*SECOND-OUTPUT/)
    expect(replaced).toContain('"hasUnreadableRecovery":false')

    // The checkpoint stays readable here, and the save that would replace it fails at its last step.
    appendFileSync(join(files, 'output.log'), Buffer.alloc(64, 7))
    failingRename.endsWith = 'checkpoint.json'
    await adapter.spawn(pane)
    // Sleeping now would end the shell with its newest output in no file.
    await expect(printAndSleep('HELD-OUTPUT')).rejects.toThrow('could not be written')
    expect(
      JSON.stringify(await new HistoryReader(historyPath).detectColdRestoreState('pane'))
    ).toMatch(/ROW-0-.*FIRST-OUTPUT.*SECOND-OUTPUT/)

    failingRename.endsWith = null
    expect(await printAndSleep('THIRD-OUTPUT')).toMatch(
      /ROW-0-.*ROW-2999-.*FIRST-OUTPUT.*SECOND-OUTPUT.*HELD-OUTPUT.*THIRD-OUTPUT/
    )
  })

  it.each([
    [
      'a cut-off last record',
      encodeLogBatch(1, [{ kind: 'output', data: 'TORN' }]).subarray(0, -7),
      false
    ],
    ['garbage in the log', Buffer.alloc(64, 7), false],
    ['garbage in the log and the app dying before the first save', Buffer.alloc(64, 7), true],
    ['the app dying before the first save', Buffer.alloc(0), true]
  ])('keeps every readable old row over two restarts after %s', async (_, tail, appDies) => {
    const { restart, crashApp, print, printAndSleep, historyPath } = restartableHost()
    const pane = { sessionId: 'pane', cols: 80, rows: 24 }
    const first = await restart()
    await first.spawn({ ...pane, isNewSession: true })
    // More rows than the daemon keeps itself.
    print(Array.from({ length: 3000 }, (_row, i) => `ROW-${i}-\r\n`).join(''))
    await printAndSleep('FIRST-OUTPUT')
    appendFileSync(join(historyPath, getHistorySessionDirName('pane'), 'output.log'), tail)

    const second = await restart()
    await second.spawn(pane)
    print('SECOND-OUTPUT\r\n')
    const unsaved = Array.from({ length: appDies ? 1500 : 0 }, (_row, i) => `NEW-${i}-`)
    print(unsaved.map((row) => `${row}\r\n`).join(''))
    if (appDies) {
      // Attach-only reads no files first; the damaged case needs that read.
      await crashApp().spawn({ ...pane, attachOnly: tail.length === 0 })
    }
    print('LATE-OUTPUT\r\n')
    // No snapshot first: reading one would itself save.
    await adapter!.shutdown('pane', { keepHistory: true, immediate: true })

    const third = await restart()
    const restored = (await third.spawn(pane)).coldRestore?.scrollback ?? ''
    expect(restored).toMatch(/ROW-0-[^]*ROW-2999-[^]*FIRST-OUTPUT\r\nSECOND-OUTPUT[^]*LATE-OUTPUT/)
    // Each once and in order: the daemon alone keeps only about 1,000 rows.
    expect(restored.match(/NEW-\d+-/g) ?? []).toEqual(unsaved)
    expect(restored.match(/ROW-\d+-/g)).toHaveLength(3000)
  })

  it.skipIf(process.getuid?.() === 0).each(['meta.json', 'checkpoint.json', 'output.log'])(
    'restores and keeps saving every row after a restart that finds %s locked for a moment',
    async (name) => {
      const { restart, print, printAndSleep, historyPath } = restartableHost()
      const pane = { sessionId: 'pane', cols: 80, rows: 24 }
      const first = await restart()
      await first.spawn({ ...pane, isNewSession: true })
      print('FIRST-OUTPUT\r\n')
      await printAndSleep('LAST-CHECKPOINTED')
      const files = join(historyPath, getHistorySessionDirName('pane'))
      const { generation } = JSON.parse(readFileSync(join(files, 'checkpoint.json'), 'utf8'))
      writeFileSync(
        join(files, 'output.log'),
        Buffer.concat([
          encodeLogHeader(generation),
          encodeLogBatch(1_000_000, [{ kind: 'output', data: 'ONLY-IN-LOG' }])
        ])
      )

      const second = await restart()
      const file = join(files, name)
      chmodSync(file, 0)
      releaseLock.run = () => chmodSync(file, 0o600)
      expect((await second.spawn(pane)).coldRestore?.scrollback ?? '').toMatch(
        /FIRST-OUTPUT[^]*LAST-CHECKPOINTED[^]*ONLY-IN-LOG/
      )

      await printAndSleep('AFTER-THE-LOCK')
      const third = await restart()
      expect((await third.spawn(pane)).coldRestore?.scrollback ?? '').toMatch(
        /FIRST-OUTPUT[^]*LAST-CHECKPOINTED[^]*ONLY-IN-LOG[^]*AFTER-THE-LOCK/
      )
    }
  )

  it.skipIf(process.getuid?.() === 0)(
    "keeps the checkpoint it read and another Orca's newer lines when the second look is refused",
    async () => {
      const { restart, print, printAndSleep, historyPath } = restartableHost()
      const pane = { sessionId: 'pane', cols: 80, rows: 24 }
      const first = await restart()
      await first.spawn({ ...pane, isNewSession: true })
      print('FIRST-OUTPUT\r\n')
      await printAndSleep('LAST-CHECKPOINTED')
      const files = join(historyPath, getHistorySessionDirName('pane'))
      const { generation } = JSON.parse(readFileSync(join(files, 'checkpoint.json'), 'utf8'))
      writeFileSync(
        join(files, 'output.log'),
        Buffer.concat([
          encodeLogHeader(generation),
          encodeLogBatch(1_000_000, [{ kind: 'output', data: 'ONLY-IN-LOG' }])
        ])
      )
      chmodSync(join(files, 'output.log'), 0)

      const second = await restart()
      releaseLock.run = () => {
        chmodSync(join(files, 'output.log'), 0o600)
        appendFileSync(
          join(files, 'output.log'),
          encodeLogBatch(1_000_001, [{ kind: 'output', data: 'OTHER-ORCA' }])
        )
        chmodSync(join(files, 'meta.json'), 0)
      }
      expect((await second.spawn(pane)).coldRestore?.scrollback ?? '').toMatch(
        /FIRST-OUTPUT[^]*LAST-CHECKPOINTED/
      )
      expect(readFileSync(join(files, 'output.log'), 'latin1')).toContain('OTHER-ORCA')
    }
  )
})
