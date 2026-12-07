import '../../pty-subprocess/testing/mock-descendant-sweep'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DaemonServer } from '../../server/daemon-server'
import { getDaemonSocketPath } from '../../launch/daemon-spawner'
import type { SubprocessHandle } from '../../sessions/session-subprocess-handle'
import type { PtyWriteUnavailableEvent } from '../../../providers/pty/events'
import { DaemonPtyAdapter } from './daemon-pty-adapter'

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

// STA-23829: a daemon kept from an older Orca (no respawn) must still re-attach its panes after a drop.
describe.skipIf(process.platform === 'win32')('kept daemon endpoint loss', () => {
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

  it('tells its live panes to re-attach once the kept daemon is reachable again', async () => {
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
})
