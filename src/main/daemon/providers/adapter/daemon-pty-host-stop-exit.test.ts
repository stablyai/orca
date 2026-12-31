import '../../pty-subprocess/testing/mock-descendant-sweep'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TerminalExitCause } from '#shared/terminal/pty/lifecycle/terminal-exit-cause'
import type * as HostShutdownState from '../../../host/host-shutdown-state'
import type * as SystemSessionEnding from '../../../host/system-session-ending'
import { setupTerminals } from '../../../runtime/terminal/layout/orca-runtime-layout-owner-start-fixture'
import { getDaemonSocketPath } from '../../launch/daemon-spawner'
import type { DaemonPtyRouterExitEvent } from '../../protocol/daemon-pty-router-events'
import { DaemonServer } from '../../server/daemon-server'
import type { SubprocessHandle } from '../../sessions/session-subprocess-handle'
import { HistoryReader } from '../../history/restoration/history-reader'
import { DaemonClient } from '../../transport/client/daemon-client'
import type { ReadRunningWslDistros } from '../wsl/daemon-wsl-pane-exit'
import { DaemonPtyAdapter } from './daemon-pty-adapter'

const shutdown = vi.hoisted(() => ({ requested: false, sessionEnding: false }))
vi.mock('../../../host/host-shutdown-state', async (importOriginal) => ({
  ...(await importOriginal<typeof HostShutdownState>()),
  isHostShuttingDown: () => shutdown.requested
}))
vi.mock('../../../host/system-session-ending', async (importOriginal) => ({
  ...(await importOriginal<typeof SystemSessionEnding>()),
  isSystemSessionEnding: () => shutdown.sessionEnding
}))

type EndProcess = (code: number, cause?: TerminalExitCause) => void

const SIGTERM: TerminalExitCause = { kind: 'signaled', signal: 15 }

describe('terminals ending as their host goes down', () => {
  const cleanups: (() => unknown)[] = []

  afterEach(async () => {
    shutdown.requested = false
    shutdown.sessionEnding = false
    for (const cleanup of cleanups.splice(0).toReversed()) {
      await cleanup()
    }
  })

  function spawnInDistro(wslDistro: string | undefined): void {
    const { request } = DaemonClient.prototype
    const spy = vi.spyOn(DaemonClient.prototype, 'request')
    cleanups.push(() => spy.mockRestore())
    spy.mockImplementation(async function (this: DaemonClient, type, ...args) {
      const reply = await request.call(this, type, ...args)
      return type === 'createOrAttach' && wslDistro ? { ...Object(reply), wslDistro } : reply
    })
  }

  /** Saved, used terminal tabs whose processes run in a daemon, wired as the server wires them. */
  async function runningTabs(
    count: number,
    readHostStopping?: () => Promise<boolean>,
    readRunningWslDistros?: ReadRunningWslDistros
  ) {
    const { runtime, store, terminals } = await setupTerminals(count)
    const dir = mkdtempSync(join(tmpdir(), 'orca-host-stop-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
    const endpoint = { socketPath: getDaemonSocketPath(dir), tokenPath: join(dir, 'daemon.token') }
    const processes: EndProcess[] = []
    const server = new DaemonServer({
      ...endpoint,
      hostTerminalLedgerDir: join(dir, 'terminals'),
      spawnSubprocess: (): SubprocessHandle => {
        const index = processes.push(() => {}) - 1
        const end: EndProcess = (code, cause) => processes[index]!(code, cause)
        return {
          pid: 45102,
          getForegroundProcess: () => null,
          write() {},
          resize() {},
          kill: () => end(0, SIGTERM),
          terminateOwnedTree: () => 'unavailable' as const,
          forceKill: () => end(0, SIGTERM),
          signal() {},
          onData() {},
          onExit(callback) {
            processes[index] = callback
          },
          dispose() {}
        }
      }
    })
    await server.start()
    cleanups.push(() => server.shutdown())
    const adapter = new DaemonPtyAdapter({
      ...endpoint,
      historyPath: join(dir, 'history'),
      readHostStopping,
      readRunningWslDistros,
      preservedEndpointLossProbeDelaysMs: [0],
      preservedDaemonExited: () => true
    })
    cleanups.push(() => adapter.dispose())
    const exits: DaemonPtyRouterExitEvent[] = []
    adapter.onExit((exit: DaemonPtyRouterExitEvent) => {
      exits.push(exit)
      void runtime.parts.exits.onPtyExit(exit.id, exit.code, undefined, {
        providerExitObserved: true,
        cause: exit.cause,
        hostLost: exit.hostLost
      })
    })
    for (let index = 1; index <= count; index += 1) {
      await adapter.spawn({ sessionId: `pty-${index}`, cols: 80, rows: 24 })
    }
    for (const { handle } of terminals) {
      await runtime.parts.input.sendTerminal(
        handle,
        { text: 'ls', enter: true },
        { inputKind: 'driving', bypassPluginHooks: true }
      )
    }
    return {
      adapter,
      endAll: (code: number, cause?: TerminalExitCause) =>
        processes.forEach((end) => end(code, cause)),
      endLatest: (code: number, cause?: TerminalExitCause) => processes.at(-1)!(code, cause),
      exits,
      historyIsRestorable: (id: string) =>
        new HistoryReader(join(dir, 'history')).hasRestorableHistory(id),
      stopDaemon: () => server.shutdown(),
      savedTabs: () => Object.values(store.getWorkspaceSession().tabsByWorktree).flat()
    }
  }

  it.each<[string, number, TerminalExitCause | undefined]>([
    ['SIGTERM', 0, SIGTERM],
    ['SIGKILL, after the scope stop timed out', 0, { kind: 'signaled', signal: 9 }],
    ['a shell that turned the signal into a status', 143, { kind: 'exited', exitCode: 143 }],
    ['a daemon too old to report causes', 0, undefined]
  ])('keeps every saved tab: %s', async (_, code, cause) => {
    const { endAll, exits, savedTabs } = await runningTabs(3, async () => true)

    endAll(code, cause)

    await vi.waitFor(() => expect(exits).toHaveLength(3))
    expect(savedTabs()).toHaveLength(3)
    expect(exits[0]).toMatchObject({ code: -1, hostLost: true, hostStopping: true })
  })

  // Windows ends the terminals seconds before it tells Orca that the session ends.
  it.each([
    ['a Windows shell', undefined],
    ['a WSL shell, its distro still listed', 'Ubuntu']
  ])('keeps the tabs Windows ends at shutdown: %s', async (_, wslDistro) => {
    spawnInDistro(wslDistro)
    const readRunning = vi.fn(async () => ({
      status: 'confirmed' as const,
      distros: ['Ubuntu']
    }))
    const { endAll, exits, historyIsRestorable, savedTabs } = await runningTabs(
      2,
      undefined,
      readRunning
    )

    endAll(0x40010004, { kind: 'exited', exitCode: 0x40010004 })

    await vi.waitFor(() => expect(exits).toHaveLength(2))
    expect(savedTabs()).toHaveLength(2)
    expect(exits[0]).toMatchObject({ code: -1, hostLost: true, hostStopping: true })
    expect(historyIsRestorable('pty-1')).toBe(true)
    expect(readRunning).not.toHaveBeenCalled()
  })

  it('keeps a WSL tab when Windows says the session ends while WSL is asked', async () => {
    spawnInDistro('Ubuntu')
    const { endAll, exits, historyIsRestorable, savedTabs } = await runningTabs(
      1,
      undefined,
      async () => {
        shutdown.sessionEnding = true
        return { status: 'unavailable' }
      }
    )

    endAll(1, { kind: 'exited', exitCode: 1 })

    await vi.waitFor(() => expect(exits).toHaveLength(1))
    expect(savedTabs()).toHaveLength(1)
    expect(historyIsRestorable('pty-1')).toBe(true)
  })

  it.each([
    ['Ctrl+C', 0xc000013a],
    ['exit 1', 1],
    ['exit', 0]
  ])('closes the tab of a Windows shell the user ended: %s', async (_, code) => {
    const { endAll, exits, savedTabs } = await runningTabs(1)

    endAll(code, { kind: 'exited', exitCode: code })

    await vi.waitFor(() => expect(exits).toHaveLength(1))
    expect(savedTabs()).toHaveLength(0)
  })

  it('keeps the tabs once the server itself was told to stop, whatever systemd answers', async () => {
    const { endAll, exits, savedTabs } = await runningTabs(2, async () => {
      shutdown.requested = true
      return false
    })

    endAll(0, SIGTERM)

    await vi.waitFor(() => expect(exits).toHaveLength(2))
    expect(savedTabs()).toHaveLength(2)
  })

  it('keeps the tab of a program that answers SIGTERM with a clean exit while the server stops', async () => {
    const { endAll, exits, savedTabs } = await runningTabs(1, async () => false)
    shutdown.requested = true

    endAll(0, { kind: 'exited', exitCode: 0 })

    await vi.waitFor(() => expect(exits).toHaveLength(1))
    expect(savedTabs()).toHaveLength(1)
  })

  it.each<[string, (tabs: Awaited<ReturnType<typeof runningTabs>>) => unknown]>([
    ['the daemon is lost', ({ stopDaemon }) => stopDaemon()],
    [
      'the daemon is restarted',
      ({ adapter }) => adapter.fanoutSyntheticExits(-1, { replacedByRestart: true })
    ]
  ])('reports one exit when %s while the host is being asked', async (_, endOtherwise) => {
    const answer = Promise.withResolvers<boolean>()
    const readHostStopping = vi.fn(() => answer.promise)
    const tabs = await runningTabs(1, readHostStopping)
    tabs.endAll(0, SIGTERM)
    await vi.waitFor(() => expect(readHostStopping).toHaveBeenCalled())

    await endOtherwise(tabs)
    await vi.waitFor(() => expect(tabs.exits).toHaveLength(1))
    answer.resolve(false)
    await setImmediate()

    expect(tabs.exits).toEqual([expect.objectContaining({ code: -1 })])
  })

  it('drops an exit being checked once a replacement terminal has ended too', async () => {
    const answer = Promise.withResolvers<boolean>()
    const readHostStopping = vi.fn(() => answer.promise)
    const { adapter, endAll, endLatest, exits } = await runningTabs(1, readHostStopping)
    endAll(0, SIGTERM)
    await vi.waitFor(() => expect(readHostStopping).toHaveBeenCalled())
    const replacement = await adapter.spawn({ sessionId: 'pty-1', cols: 80, rows: 24 })
    endLatest(0, { kind: 'exited', exitCode: 0 })
    await vi.waitFor(() => expect(exits).toHaveLength(1))

    answer.resolve(true)
    await setImmediate()

    expect(exits).toEqual([
      expect.objectContaining({ code: 0, incarnationId: replacement.incarnationId })
    ])
  })

  it('keeps a replacement terminal running on a daemon that names no incarnations', async () => {
    const { request } = DaemonClient.prototype
    const spy = vi.spyOn(DaemonClient.prototype, 'request')
    cleanups.push(() => spy.mockRestore())
    spy.mockImplementation(async function (this: DaemonClient, type, ...args) {
      const reply = await request.call(this, type, ...args)
      return type === 'createOrAttach' ? { ...Object(reply), incarnationId: undefined } : reply
    })
    const answer = Promise.withResolvers<boolean>()
    const readHostStopping = vi.fn(() => answer.promise)
    const { adapter, endAll, exits } = await runningTabs(1, readHostStopping)
    endAll(0, SIGTERM)
    await vi.waitFor(() => expect(readHostStopping).toHaveBeenCalled())
    await adapter.spawn({ sessionId: 'pty-1', cols: 80, rows: 24 })

    answer.resolve(false)
    await setImmediate()

    expect(exits).toEqual([])
    expect(adapter.hasPty('pty-1')).toBe(true)
  })

  it('keeps the history restorable after the adapter is disposed', async () => {
    const { adapter, endAll, exits, historyIsRestorable } = await runningTabs(1, async () => true)
    endAll(0, SIGTERM)
    await vi.waitFor(() => expect(exits).toHaveLength(1))

    adapter.dispose()
    await setImmediate()

    expect(historyIsRestorable('pty-1')).toBe(true)
  })

  it.each([
    ['while the host is still being asked', false],
    ['once the host is known to be going down', true]
  ])('keeps the history of a terminal that ends during a re-attach: %s', async (_, answerFirst) => {
    const answer = Promise.withResolvers<boolean>()
    const readHostStopping = vi.fn(() => answer.promise)
    const { adapter, endAll, exits, historyIsRestorable } = await runningTabs(1, readHostStopping)
    const { request } = DaemonClient.prototype
    const spy = vi.spyOn(DaemonClient.prototype, 'request')
    cleanups.push(() => spy.mockRestore())
    spy.mockImplementation(async function (this: DaemonClient, type, ...args) {
      const reply = await request.call(this, type, ...args)
      if (type === 'createOrAttach') {
        endAll(0, SIGTERM)
        await vi.waitFor(() => expect(readHostStopping).toHaveBeenCalled())
        if (answerFirst) {
          answer.resolve(true)
          await vi.waitFor(() => expect(exits).toHaveLength(1))
        }
      }
      return reply
    })

    await expect(adapter.attach('pty-1')).rejects.toThrow()
    answer.resolve(true)

    await vi.waitFor(() => expect(exits).toHaveLength(1))
    expect(historyIsRestorable('pty-1')).toBe(true)
    expect(adapter.hasPty('pty-1')).toBe(false)
  })

  it('retires a terminal that a signal ends while its host keeps running', async () => {
    const { endAll, exits, savedTabs } = await runningTabs(1, async () => false)

    endAll(0, SIGTERM)

    await vi.waitFor(() => expect(exits).toHaveLength(1))
    expect(exits[0]).toMatchObject({ code: 0, cause: SIGTERM })
    expect(savedTabs()).toHaveLength(0)
  })

  it('never asks the host about a clean exit or a requested close', async () => {
    const readHostStopping = vi.fn(async () => true)
    const { adapter, endAll, exits } = await runningTabs(1, readHostStopping)
    endAll(0, { kind: 'exited', exitCode: 0 })
    await vi.waitFor(() => expect(exits).toHaveLength(1))

    await adapter.spawn({ sessionId: 'closed', cols: 80, rows: 24 })
    await adapter.shutdown('closed', { immediate: true })
    await vi.waitFor(() => expect(exits).toHaveLength(2))

    expect(readHostStopping).not.toHaveBeenCalled()
  })
})
