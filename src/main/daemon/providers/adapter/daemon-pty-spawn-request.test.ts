import '../../pty-subprocess/testing/mock-descendant-sweep'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DaemonPtyAdapter } from './daemon-pty-adapter'
import { DaemonServer } from '../../server/daemon-server'
import { getDaemonSocketPath } from '../../launch/daemon-spawner'
import type { SubprocessHandle } from '../../sessions/session-subprocess-handle'
import type { TerminalHostOptions } from '../../terminal-host/terminal-host-options'
import type * as HelloHandshake from '../../transport/client/daemon-client-hello-handshake'

type SpawnRequest = Parameters<TerminalHostOptions['spawnSubprocess']>[0]

// The Node daemon never advertises clientShellLaunchPlan; this stands in for orca-terminal-host.
const hello = vi.hoisted(() => ({ advertisesClientShellLaunchPlan: false }))
vi.mock('../../transport/client/daemon-client-hello-handshake', async (importOriginal) => {
  const actual = await importOriginal<typeof HelloHandshake>()
  return {
    ...actual,
    sendDaemonHello: async (request: Parameters<typeof actual.sendDaemonHello>[0]) => ({
      ...(await actual.sendDaemonHello(request)),
      clientShellLaunchPlan: request.role === 'control' && hello.advertisesClientShellLaunchPlan
    })
  }
})

function createMockSubprocess(): SubprocessHandle {
  let notifyExit: ((code: number) => void) | undefined
  return {
    pid: 999_999_998,
    getForegroundProcess: () => null,
    write() {},
    resize() {},
    kill: () => notifyExit?.(0),
    terminateOwnedTree: () => 'unavailable',
    forceKill: () => notifyExit?.(137),
    signal() {},
    onData() {},
    onExit(callback) {
      notifyExit = callback
    },
    dispose() {}
  }
}

let dir: string
let server: DaemonServer
let adapter: DaemonPtyAdapter
let spawned: SpawnRequest[]

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'daemon-client-shell-launch-'))
  vi.stubEnv('ORCA_USER_DATA_PATH', dir)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  spawned = []
  hello.advertisesClientShellLaunchPlan = false
  const socketPath = getDaemonSocketPath(dir)
  const tokenPath = join(dir, 'test.token')
  server = new DaemonServer({
    socketPath,
    tokenPath,
    spawnSubprocess: (opts) => {
      spawned.push(opts)
      return createMockSubprocess()
    },
    hostTerminalLedgerDir: join(dir, 'terminals')
  })
  await server.start()
  adapter = new DaemonPtyAdapter({ socketPath, tokenPath })
})

afterEach(async () => {
  await adapter.disconnectOnly()
  await server.shutdown()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

// orca-terminal-host spawns shellOverride + terminalShellArgs verbatim (#55089).
it.skipIf(process.platform === 'win32')(
  'sends the resolved Unix launch only to a host that advertises it',
  async () => {
    hello.advertisesClientShellLaunchPlan = true
    await adapter.spawn({
      sessionId: 'planned',
      cols: 80,
      rows: 24,
      shellOverride: '/nonexistent/fish'
    })

    const request = spawned.at(-1)!
    expect(['/bin/zsh', '/bin/bash', '/bin/sh']).toContain(request.shellOverride)
    expect(request.env?.SHELL).toBe(request.shellOverride)
    expect(request.terminalShellArgs).toEqual(['-l'])

    // The host runs startup commands with `-c`, so they get only the fallback shell.
    await adapter.spawn({
      sessionId: 'planned-command',
      cols: 80,
      rows: 24,
      shellOverride: '/nonexistent/fish',
      command: 'true'
    })
    const commandRequest = spawned.at(-1)!
    expect(commandRequest.shellOverride).toBe(request.shellOverride)
    expect(commandRequest.terminalShellArgs).toBeUndefined()
  }
)

it.skipIf(process.platform === 'win32')(
  'keeps the verbatim request for a host that does not advertise it',
  async () => {
    await adapter.spawn({
      sessionId: 'verbatim',
      cols: 80,
      rows: 24,
      shellOverride: '/nonexistent/fish'
    })

    const request = spawned.at(-1)!
    expect(request.shellOverride).toBe('/nonexistent/fish')
    expect(request.terminalShellArgs).toBeUndefined()
  }
)
