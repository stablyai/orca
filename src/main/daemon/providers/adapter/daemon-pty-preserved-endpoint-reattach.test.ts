import '../../pty-subprocess/testing/mock-descendant-sweep'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DaemonServer } from '../../server/daemon-server'
import { getDaemonSocketPath } from '../../launch/daemon-spawner'
import type { DaemonPtyRouterExitEvent } from '../../protocol/daemon-pty-router-events'
import type { SubprocessHandle } from '../../sessions/session-subprocess-handle'
import type { PtyWriteUnavailableEvent } from '../../../providers/pty/events'
import {
  acquireHostUninstallValidationFence,
  runHostDaemonLaunch
} from '../../../startup/quit/host-shutdown-state'
import { DaemonPtyAdapter } from './daemon-pty-adapter'
import { DaemonPtyRouter } from '../routing/daemon-pty-router'
import { LocalPtyProviderChangedError } from '../lifecycle/daemon-restart-state'

function idleSubprocess(): SubprocessHandle {
  let onExitCb: ((code: number) => void) | null = null
  const exit = (): void => onExitCb?.(0)
  return {
    pid: 45102,
    getForegroundProcess: () => null,
    write() {},
    resize() {},
    kill: exit,
    terminateOwnedTree: () => 'unavailable' as const,
    forceKill: exit,
    signal() {},
    onData() {},
    onExit(cb) {
      onExitCb = cb
    },
    dispose() {}
  }
}

function dropControlSockets(server: DaemonServer): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test reaches DaemonServer's private connections registry to inject a transport drop.
  const { connections } = server as unknown as {
    connections: { values: () => IterableIterator<{ controlSocket: { destroy: () => void } }> }
  }
  for (const client of connections.values()) {
    client.controlSocket.destroy()
  }
}

describe('daemon endpoint loss', () => {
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

  it('reports host loss only for panes absent from the replacement daemon', async () => {
    dir = mkdtempSync(join(tmpdir(), 'orca-respawn-'))
    const endpoint = { socketPath: getDaemonSocketPath(dir), tokenPath: join(dir, 'daemon.token') }
    const options = {
      ...endpoint,
      spawnSubprocess: idleSubprocess,
      hostTerminalLedgerDir: join(dir, 'terminals')
    }
    server = new DaemonServer(options)
    await server.start()
    const survivor = { sessionId: 'survivor', cols: 80, rows: 24 }
    adapter = new DaemonPtyAdapter({
      ...endpoint,
      respawn: async () => {
        server = new DaemonServer(options)
        await server.start()
        const owner = new DaemonPtyAdapter(endpoint)
        try {
          await owner.spawn(survivor)
        } finally {
          owner.dispose()
        }
      }
    })
    const exits: DaemonPtyRouterExitEvent[] = []
    const { promise: hostLossReported, resolve } = Promise.withResolvers<void>()
    adapter.onExit((event) => {
      exits.push(event)
      resolve()
    })
    await adapter.spawn(survivor)
    const lost = await adapter.spawn({ ...survivor, sessionId: 'lost' })

    dropControlSockets(server)
    await server.shutdown()

    await hostLossReported
    expect(exits).toEqual([
      {
        id: 'lost',
        incarnationId: lost.incarnationId,
        code: -1,
        hostLost: true,
        cause: { kind: 'unknown', reason: 'host_lost' }
      }
    ])
    expect(adapter.getActiveSessionIds()).toEqual(['survivor'])
    expect((await adapter.spawn({ ...survivor, attachOnly: true })).isReattach).toBe(true)
    expect(adapter.write(survivor.sessionId, 'echo ok\r')).toBe(true)
  })

  it('recovers a dropped stream once after uninstall validation rolls back without more input', async () => {
    dir = mkdtempSync(join(tmpdir(), 'orca-reconfirm-'))
    const endpoint = { socketPath: getDaemonSocketPath(dir), tokenPath: join(dir, 'daemon.token') }
    server = new DaemonServer({
      ...endpoint,
      spawnSubprocess: idleSubprocess,
      hostTerminalLedgerDir: join(dir, 'terminals')
    })
    await server.start()
    adapter = new DaemonPtyAdapter({ ...endpoint, respawn: async () => {} })
    const events: string[] = []
    adapter.onWriteUnavailable(({ id }) => events.push(id))
    await adapter.spawn({ sessionId: 'survivor', cols: 80, rows: 24 })
    const release = acquireHostUninstallValidationFence()
    const releaseNested = acquireHostUninstallValidationFence()
    try {
      dropControlSockets(server)
      await expect.poll(() => adapter?.getDaemonIdentity()).toBeNull()
      releaseNested()
      await Promise.resolve()
      expect(events).toEqual([])
    } finally {
      releaseNested()
      release()
    }
    await expect.poll(() => adapter?.getDaemonIdentity()).not.toBeNull()
    expect(events).toEqual(['survivor'])
  })

  it.each(['uninstall', 'restart'])('retries a respawn interrupted by %s', async (guard) => {
    dir = mkdtempSync(join(tmpdir(), 'orca-rollback-'))
    const endpoint = { socketPath: getDaemonSocketPath(dir), tokenPath: join(dir, 'daemon.token') }
    const options = {
      ...endpoint,
      spawnSubprocess: idleSubprocess,
      hostTerminalLedgerDir: join(dir, 'terminals')
    }
    server = new DaemonServer(options)
    await server.start()
    const started = Promise.withResolvers<void>()
    let first = true
    adapter = new DaemonPtyAdapter({
      ...endpoint,
      respawn: () =>
        runHostDaemonLaunch(async (signal) => {
          if (first) {
            first = false
            started.resolve()
            if (guard === 'restart') {
              throw new LocalPtyProviderChangedError()
            }
            await new Promise<void>((_, reject) => {
              signal.addEventListener('abort', () => reject(signal.reason), { once: true })
            })
          }
          server = new DaemonServer(options)
          await server.start()
        })
    })
    const lost: string[] = []
    adapter.onExit((event) => lost.push(event.id))
    await adapter.spawn({ sessionId: 'dropped', cols: 80, rows: 24 })
    dropControlSockets(server)
    await server.shutdown()
    await started.promise
    if (guard === 'uninstall') {
      const release = acquireHostUninstallValidationFence()
      release()
    }
    await expect.poll(() => lost).toEqual(['dropped'])
    expect(adapter.getActiveSessionIds()).toEqual([])
  })

  // STA-23829: a daemon kept from an older Orca (no respawn) must still re-attach its panes after a drop.
  it.skipIf(process.platform === 'win32')('reattaches panes on a kept daemon', async () => {
    dir = mkdtempSync(join(tmpdir(), 'sta-23829-'))
    const socketPath = getDaemonSocketPath(dir)
    const tokenPath = join(dir, 'daemon.token')
    server = new DaemonServer({
      socketPath,
      tokenPath,
      spawnSubprocess: idleSubprocess,
      hostTerminalLedgerDir: join(dir, 'terminals')
    })
    await server.start()
    adapter = new DaemonPtyAdapter({
      socketPath,
      tokenPath,
      preservedEndpointLossProbeDelaysMs: [0]
    })
    const events: PtyWriteUnavailableEvent[] = []
    adapter.onWriteUnavailable((event) => events.push(event))
    const exits: string[] = []
    adapter.onExit(({ id }) => exits.push(id))

    await adapter.spawn({ sessionId: 'kept-pty', cols: 80, rows: 24 })
    dropControlSockets(server)

    await expect.poll(() => events.map((event) => event.id)).toEqual(['kept-pty'])
    expect(events[0].lostConnection).toEqual(expect.any(Number))
    expect(exits).toEqual([])
    expect(await adapter.listsSession('kept-pty')).toBe(true)
  })

  it('delivers host loss before dropping an exited Windows daemon from the router', async () => {
    dir = mkdtempSync(join(tmpdir(), 'orca-exited-'))
    const start = async (name: string) => {
      const endpoint = {
        socketPath: getDaemonSocketPath(join(dir!, name)),
        tokenPath: join(dir!, name, 'daemon.token')
      }
      mkdirSync(join(dir!, name))
      const started = new DaemonServer({
        ...endpoint,
        launchNonce: name,
        startedAtMs: 1,
        spawnSubprocess: idleSubprocess,
        hostTerminalLedgerDir: join(dir!, name, 'terminals')
      })
      await started.start()
      return {
        server: started,
        adapter: new DaemonPtyAdapter({ ...endpoint, preservedEndpointLossProbeDelaysMs: [500] })
      }
    }
    const current = await start('current')
    const legacy = await start('legacy')
    server = current.server
    adapter = current.adapter
    const router = new DaemonPtyRouter({ current: current.adapter, legacy: [legacy.adapter] })
    try {
      const exits: DaemonPtyRouterExitEvent[] = []
      router.onExit((event) => exits.push(event))
      await legacy.adapter.spawn({ sessionId: 'kept-pty', cols: 80, rows: 24 })
      dropControlSockets(legacy.server)
      await expect.poll(() => legacy.adapter.getDaemonIdentity()).toBeNull()
      await legacy.server.shutdown()
      vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
      // Both servers share this process, so its own PID stands in for the exited daemon's.
      vi.spyOn(process, 'kill').mockImplementation(() => {
        throw Object.assign(new Error('process exited'), { code: 'ESRCH' })
      })

      await expect(router.listProcesses()).rejects.toMatchObject({ syscall: 'connect' })
      expect(router.getLegacyAdapters()).toEqual([legacy.adapter])
      await expect
        .poll(() => exits, { timeout: 5_000 })
        .toMatchObject([{ id: 'kept-pty', hostLost: true }])
      await expect(router.listProcesses()).resolves.toEqual([])
      expect(router.getLegacyAdapters()).toEqual([])
    } finally {
      vi.restoreAllMocks()
      router.dispose()
    }
  })
})
