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

const RETENTION_MS = 60 * 60 * 1000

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
  const adapters: DaemonPtyAdapter[] = []
  let clockMs = 1_000_000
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
    attachments: server.attachments,
    log,
    retentionMs,
    now: () => clockMs
  })
  return {
    dir,
    server,
    adapters,
    retirement,
    logged,
    handles,
    spawnDetached: async (sessionId: string): Promise<void> => {
      const adapter = new DaemonPtyAdapter({ socketPath, tokenPath })
      adapters.push(adapter)
      await adapter.spawn({ sessionId, cols: 80, rows: 24 })
      await adapter.disconnectOnly()
      await vi.waitFor(() => {
        expect(server.host.hasAttachedClients(sessionId)).toBe(false)
      })
    },
    spawnWatched: async (sessionId: string): Promise<void> => {
      const adapter = new DaemonPtyAdapter({ socketPath, tokenPath })
      adapters.push(adapter)
      await adapter.spawn({ sessionId, cols: 80, rows: 24 })
    },
    advance: (ms: number): void => {
      clockMs += ms
    },
    clock: (): number => clockMs
  }
}

type Harness = Awaited<ReturnType<typeof startRetirementHarness>>

let harness: Harness | undefined
afterEach(async () => {
  if (harness) {
    await Promise.allSettled(harness.adapters.map((adapter) => adapter.disconnectOnly()))
    await harness.server.shutdown()
    rmSync(harness.dir, { recursive: true, force: true })
    harness = undefined
  }
})

async function waitForRetired(
  logged: { event: string; details: Record<string, unknown> }[]
): Promise<Record<string, unknown>> {
  return await vi.waitFor(() => {
    const found = logged.find((entry) => entry.event === 'session-auto-retired')
    if (!found) {
      throw new Error('session-auto-retired was not logged')
    }
    return found.details
  })
}

function expectNoKills(harness: Harness): void {
  for (const handle of harness.handles) {
    expect(handle.forceKill).not.toHaveBeenCalled()
  }
  expect(harness.logged.filter((entry) => entry.event === 'session-auto-retired')).toEqual([])
}

describe('daemon idle session retirement', () => {
  it('retires a detached session only after the full retention bound', async () => {
    harness = await startRetirementHarness(RETENTION_MS)
    await harness.spawnDetached('leaked')
    await harness.retirement.sweep()
    expectNoKills(harness)
    harness.advance(RETENTION_MS + 1)
    await harness.retirement.sweep()
    expect(await waitForRetired(harness.logged)).toMatchObject({
      sessionId: 'leaked',
      outcome: 'ended'
    })
  })

  it('keeps a session a viewer watches and one still inside the bound', async () => {
    harness = await startRetirementHarness(RETENTION_MS)
    await harness.spawnDetached('recent')
    await harness.spawnDetached('watched')
    vi.spyOn(harness.server.host, 'hasAttachedClients').mockImplementation((id) => id === 'watched')
    await harness.retirement.sweep()
    harness.advance(RETENTION_MS / 2)
    await harness.retirement.sweep()
    expectNoKills(harness)
  })

  it('restarts retention when a viewer reattaches between sweeps', async () => {
    harness = await startRetirementHarness(RETENTION_MS)
    await harness.spawnDetached('resumed')
    await harness.retirement.sweep()
    const reattachedAt = harness.clock() + RETENTION_MS / 2
    vi.spyOn(harness.server.attachments, 'lastAttachAt').mockReturnValue(reattachedAt)
    harness.advance(RETENTION_MS * 2)
    await harness.retirement.sweep()
    expectNoKills(harness)
    harness.advance(RETENTION_MS + 1)
    await harness.retirement.sweep()
    expect(await waitForRetired(harness.logged)).toMatchObject({
      sessionId: 'resumed',
      outcome: 'ended'
    })
  })

  it('gives a successor session with the same id its own retention period', async () => {
    harness = await startRetirementHarness(RETENTION_MS)
    // A watched session keeps the daemon from idle-retiring itself when the tested one exits.
    await harness.spawnWatched('keeper')
    await harness.spawnDetached('reused')
    await harness.retirement.sweep()
    harness.handles[1].kill()
    harness.advance(RETENTION_MS * 2)
    await harness.spawnDetached('reused')
    await harness.retirement.sweep()
    expectNoKills(harness)
    harness.advance(RETENTION_MS + 1)
    await harness.retirement.sweep()
    expect(await waitForRetired(harness.logged)).toMatchObject({
      sessionId: 'reused',
      outcome: 'ended'
    })
  })

  it('does no retirement work while retention is disabled', async () => {
    harness = await startRetirementHarness(0)
    await harness.spawnDetached('disabled')
    const listSessions = vi.spyOn(harness.server.host, 'listSessions')
    await harness.retirement.sweep()
    expect(listSessions).not.toHaveBeenCalled()
    expect(harness.handles[0].forceKill).not.toHaveBeenCalled()
  })
})
