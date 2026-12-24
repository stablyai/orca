import '../../pty-subprocess/testing/mock-descendant-sweep'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { DaemonServer } from '../../server/daemon-server'
import { getDaemonSocketPath } from '../../launch/daemon-spawner'
import type { SubprocessHandle } from '../../sessions/session-subprocess-handle'
import {
  getPtyOwnerLauncherTheme,
  setPtyOwnerLauncherThemes
} from '../../../../shared/terminal/pty/ingress/pty-owner-color-query-colors'
import { DaemonPtyAdapter } from './daemon-pty-adapter'

function idleSubprocess(): SubprocessHandle {
  let onExitCb: ((code: number) => void) | null = null
  const exit = (): void => onExitCb?.(0)
  return {
    pid: 45103,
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

let dir: string | undefined
let server: DaemonServer | undefined
let adapter: DaemonPtyAdapter | undefined

afterEach(async () => {
  adapter?.dispose()
  await server?.shutdown()
  setPtyOwnerLauncherThemes({})
  if (dir) {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('replays launcher themes pushed while the connection was down once the same daemon reconnects', async () => {
  dir = mkdtempSync(join(tmpdir(), 'orca-theme-reconnect-'))
  const endpoint = { socketPath: getDaemonSocketPath(dir), tokenPath: join(dir, 'daemon.token') }
  server = new DaemonServer({
    ...endpoint,
    spawnSubprocess: idleSubprocess,
    hostTerminalLedgerDir: join(dir, 'terminals')
  })
  await server.start()
  adapter = new DaemonPtyAdapter(endpoint)
  const theme = { colors: { foreground: '#141414', background: '#f5f5f5' } }
  const pushed: boolean[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test reaches the adapter's private client to push from inside its disconnect notice.
  const { client } = adapter as unknown as {
    client: { onDisconnected: (listener: () => void) => void; isConnected: () => boolean }
  }
  // Pushed from the disconnect notice itself, so the push is certain to find the connection down.
  client.onDisconnected(() => {
    adapter?.setLauncherColorQueryThemes({ 'client-a': theme })
    pushed.push(client.isConnected())
  })
  await adapter.spawn({ sessionId: 'kept', cols: 80, rows: 24 })
  expect(getPtyOwnerLauncherTheme('client-a')).toBeUndefined()

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test reaches DaemonServer's private connections registry to inject a transport drop.
  const { connections } = server as unknown as {
    connections: { values: () => IterableIterator<{ controlSocket: { destroy: () => void } }> }
  }
  for (const client of connections.values()) {
    client.controlSocket.destroy()
  }
  await expect.poll(() => pushed).toEqual([false])

  // The live session's write recovery reconnects to the same daemon.
  await expect.poll(() => adapter?.listsSession('kept')).toBe(true)
  await expect.poll(() => getPtyOwnerLauncherTheme('client-a')?.colors).toEqual(theme.colors)
})
