import '../../pty-subprocess/testing/mock-descendant-sweep'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { HistoryManager } from '../../history/storage/history-manager'
import { getDaemonSocketPath } from '../../launch/daemon-spawner'
import { DaemonServer } from '../../server/daemon-server'
import { DaemonPtyAdapter } from './daemon-pty-adapter'

const SESSION = 'global-floating-terminal@@a1'
let dir: string
let server: DaemonServer
let adapter: DaemonPtyAdapter
let startedIn: (string | undefined)[]

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'restored-start-'))
  startedIn = []
  const socketPath = getDaemonSocketPath(dir)
  const tokenPath = join(dir, 'daemon.token')
  server = new DaemonServer({
    socketPath,
    tokenPath,
    spawnSubprocess: ({ cwd }) => {
      startedIn.push(cwd)
      let exit = (_code: number): void => {}
      return {
        pid: 45109,
        getForegroundProcess: () => null,
        write() {},
        resize() {},
        kill: () => exit(0),
        terminateOwnedTree: () => 'unavailable',
        forceKill: () => exit(0),
        signal() {},
        onData() {},
        onExit(listener) {
          exit = listener
        },
        dispose() {}
      }
    },
    hostTerminalLedgerDir: join(dir, 'terminals')
  })
  await server.start()
  adapter = new DaemonPtyAdapter({ socketPath, tokenPath, historyPath: join(dir, 'history') })
})
afterEach(async () => {
  adapter.dispose()
  await server.shutdown()
  rmSync(dir, { recursive: true, force: true })
})

async function restoreShellInside(): Promise<{ outside: string; inside: string }> {
  const outside = join(dir, 'outside')
  const inside = join(dir, 'inside')
  mkdirSync(outside)
  mkdirSync(inside)
  // Never closed, as after a crash.
  const crashed = new HistoryManager(join(dir, 'history'))
  await crashed.openSession(SESSION, { cwd: outside, cols: 80, rows: 24 })
  await crashed.appendIncrements(SESSION, 1, [
    { kind: 'output', data: `\x1b]7;file://localhost${inside}\x07$ ` }
  ])
  await adapter.spawn({ sessionId: SESSION, cwd: outside, cols: 80, rows: 24 })
  expect(startedIn).toEqual([inside])
  return { outside, inside }
}

function savedStartFolder(): string | undefined {
  return new HistoryManager(join(dir, 'history')).readMeta(SESSION)?.cwd
}

it.skipIf(process.platform === 'win32')(
  'saves the folder a restored shell started in, not the one its predecessor did',
  async () => {
    const { inside } = await restoreShellInside()
    expect(savedStartFolder()).toBe(inside)
  }
)

it.skipIf(process.platform === 'win32')(
  'keeps the start folder of a live shell that is reattached with another folder',
  async () => {
    const { outside, inside } = await restoreShellInside()

    const reattached = await adapter.spawn({ sessionId: SESSION, cwd: outside, cols: 80, rows: 24 })

    expect(reattached.isReattach).toBe(true)
    expect(startedIn).toEqual([inside])
    expect(savedStartFolder()).toBe(inside)
  }
)

it.skipIf(process.platform === 'win32')(
  'resumes an agent in the requested folder when its shell was last seen at the root',
  async () => {
    const crashed = new HistoryManager(join(dir, 'history'))
    await crashed.openSession(SESSION, { cwd: '/', cols: 80, rows: 24 })
    await crashed.appendIncrements(SESSION, 1, [{ kind: 'output', data: '$ claude\r\n' }])

    const restored = await adapter.spawn({
      sessionId: SESSION,
      cwd: dir,
      cols: 80,
      rows: 24,
      command: 'claude --resume 2b7a50c6'
    })

    expect(startedIn).toEqual([dir])
    expect(restored.startupCwdSource).toBe('request')
  }
)
