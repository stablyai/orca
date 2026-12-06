import '../../pty-subprocess/testing/mock-descendant-sweep'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DaemonPtyAdapter } from '../../providers/adapter/daemon-pty-adapter'
import { DaemonServer } from '../daemon-server'
import { DaemonIdleSessionRetirement } from '../daemon-idle-session-retirement'
import { getDaemonSocketPath } from '../../launch/daemon-spawner'
import type { SubprocessHandle } from '../../sessions/session-subprocess-handle'
import type { DaemonFileLog } from '../../observability/daemon-file-log'

function createMockSubprocess(): SubprocessHandle {
  let notifyExit: ((code: number) => void) | undefined
  return {
    pid: 999_999_999,
    getForegroundProcess: () => null,
    write() {},
    resize() {},
    kill: () => notifyExit?.(0),
    terminateOwnedTree: () => 'unavailable',
    forceKill: vi.fn(() => notifyExit?.(137)),
    signal() {},
    onData() {},
    onExit(callback) {
      notifyExit = callback
    },
    dispose() {}
  }
}

async function startRetirementHarness(retentionMs: number) {
  const dir = mkdtempSync(join(tmpdir(), 'daemon-idle-session-retirement-'))
  const socketPath = getDaemonSocketPath(dir)
  const tokenPath = join(dir, 'test.token')
  const logged: { event: string; details: Record<string, unknown> }[] = []
  const log: DaemonFileLog = {
    log: (event, details) => {
      logged.push({ event, details: details ?? {} })
    },
    close: () => {}
  }
  const handles: SubprocessHandle[] = []
  const server = new DaemonServer({
    socketPath,
    tokenPath,
    hostTerminalLedgerDir: join(dir, 'terminals'),
    idleSessionRetentionMs: retentionMs,
    log,
    spawnSubprocess: () => {
      const handle = createMockSubprocess()
      handles.push(handle)
      return handle
    }
  })
  await server.start()
  const retirement = new DaemonIdleSessionRetirement({
    host: server.host,
    log,
    retentionMs
  })
  return {
    dir,
    server,
    adapter: new DaemonPtyAdapter({ socketPath, tokenPath }),
    retirement,
    logged,
    handles
  }
}

let harness: Awaited<ReturnType<typeof startRetirementHarness>> | undefined
afterEach(async () => {
  if (harness) {
    await harness.adapter.disconnectOnly()
    await harness.server.shutdown()
    rmSync(harness.dir, { recursive: true, force: true })
    harness = undefined
  }
})

async function waitForDetached(server: DaemonServer, sessionId: string): Promise<void> {
  for (let i = 0; i < 100 && server.host.hasAttachedClients(sessionId); i++) {
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

async function waitForRetired(
  logged: { event: string; details: Record<string, unknown> }[]
): Promise<Record<string, unknown> | undefined> {
  for (let i = 0; i < 100; i++) {
    const found = logged.find((entry) => entry.event === 'session-auto-retired')
    if (found) {
      return found.details
    }
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  return undefined
}

describe('daemon idle session retirement', () => {
  it('fenced-kills an unattached session once the retention bound passes', async () => {
    harness = await startRetirementHarness(0)
    await harness.adapter.spawn({ sessionId: 'leaked', cols: 80, rows: 24 })
    await harness.adapter.disconnectOnly()
    await waitForDetached(harness.server, 'leaked')
    await harness.retirement.sweep()
    expect(harness.handles[0].forceKill).toHaveBeenCalled()
    expect(await waitForRetired(harness.logged)).toMatchObject({
      sessionId: 'leaked',
      outcome: 'ended'
    })
  })

  it('keeps a session inside the bound and one a viewer still watches', async () => {
    harness = await startRetirementHarness(60 * 60 * 1000)
    await harness.adapter.spawn({ sessionId: 'recent', cols: 80, rows: 24 })
    await harness.adapter.spawn({ sessionId: 'watched', cols: 80, rows: 24 })
    await harness.adapter.disconnectOnly()
    await waitForDetached(harness.server, 'recent')
    vi.spyOn(harness.server.host, 'hasAttachedClients').mockImplementation((id) => id === 'watched')
    await harness.retirement.sweep()
    for (const handle of harness.handles) {
      expect(handle.forceKill).not.toHaveBeenCalled()
    }
    expect(harness.logged.filter((e) => e.event === 'session-auto-retired')).toEqual([])
  })
})
