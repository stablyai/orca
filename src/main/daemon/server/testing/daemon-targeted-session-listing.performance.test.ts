import '../../pty-subprocess/testing/mock-descendant-sweep'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DaemonPtyAdapter } from '../../providers/adapter/daemon-pty-adapter'
import { DaemonPtyInventoryObservation } from '../../providers/adapter/daemon-pty-inventory-observation'
import { ProviderRelayHost } from '../../provider-relay/provider-relay-host'
import { DaemonServer } from '../daemon-server'
import { HostTerminalPolicy } from '../../admission/host-terminal-policy'
import { getDaemonSocketPath } from '../../launch/daemon-spawner'
import type { SubprocessHandle } from '../../sessions/session-subprocess-handle'

function createMockSubprocess(): SubprocessHandle {
  let notifyExit: ((code: number) => void) | undefined
  return {
    pid: 999_999_999,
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

let stop: (() => Promise<void>) | undefined
afterEach(async () => {
  vi.restoreAllMocks()
  await stop?.()
  stop = undefined
})

/** A real daemon over its socket, hosting `count` terminals. */
async function daemonWithTerminals(count: number) {
  const dir = mkdtempSync(join(tmpdir(), 'daemon-targeted-listing-'))
  const socketPath = getDaemonSocketPath(dir)
  const tokenPath = join(dir, 'test.token')
  const server = new DaemonServer({
    socketPath,
    tokenPath,
    spawnSubprocess: createMockSubprocess,
    hostTerminalLedgerDir: join(dir, 'terminals'),
    terminalLimitPolicy: new HostTerminalPolicy(null, { ORCA_DAEMON_MAX_HOST_TERMINALS: '256' })
  })
  await server.start()
  const adapter = new DaemonPtyAdapter({ socketPath, tokenPath })
  stop = async () => {
    await adapter.disconnectOnly()
    await server.shutdown()
    rmSync(dir, { recursive: true, force: true })
  }
  for (let index = 0; index < count; index += 1) {
    await adapter.spawn({ sessionId: `pty-${index}`, cols: 80, rows: 24 })
  }
  const listed = vi.spyOn(server.host, 'listSessions')
  const snapshots = vi.spyOn(DaemonPtyInventoryObservation.prototype, 'begin')
  return {
    adapter,
    /** Snapshots of every terminal the adapter owns, taken to reconcile a reply. */
    ownerSnapshots: () => snapshots.mock.calls.length,
    rowsSent: () => listed.mock.results.map((result) => result.value.length)
  }
}

// Guards the #55805 perf-scan finding: a read that wants one terminal made the daemon list and
// send every terminal it hosts (one reattachment check against 300 terminals moved 300 rows).
describe('a read that targets named terminals', () => {
  it('has the daemon send one row for one terminal among forty, and every row when untargeted', async () => {
    const { adapter, rowsSent, ownerSnapshots } = await daemonWithTerminals(40)

    const targeted = await adapter.listProcesses({ ptyIds: ['pty-7'], targetOwnerOnly: true })
    // A targeted read reconciles nothing, so it copies no list of the adapter's forty terminals.
    expect(ownerSnapshots()).toBe(0)
    const everything = await adapter.listProcesses()
    expect(ownerSnapshots()).toBe(1)

    expect(targeted.map((terminal) => terminal.id)).toEqual(['pty-7'])
    expect(everything).toHaveLength(40)
    expect(rowsSent()).toEqual([1, 40])
  })

  it('sends no row for a terminal that has exited or never existed', async () => {
    const { adapter, rowsSent } = await daemonWithTerminals(3)
    await adapter.shutdown('pty-1', { immediate: true })

    const targeted = await adapter.listProcesses({
      ptyIds: ['pty-1', 'never-started', 'pty-2', 'pty-2'],
      targetOwnerOnly: true
    })

    expect(targeted.map((terminal) => terminal.id)).toEqual(['pty-2'])
    expect(rowsSent()).toEqual([1])
  })

  it('lists several named terminals in the order an untargeted read gives them', async () => {
    const { adapter, rowsSent } = await daemonWithTerminals(4)

    const targeted = await adapter.listProcesses({
      ptyIds: ['pty-3', 'pty-1'],
      targetOwnerOnly: true
    })

    expect(targeted.map((terminal) => terminal.id)).toEqual(['pty-1', 'pty-3'])
    expect(rowsSent()).toEqual([2])
  })

  it('still answers a read whose target is too long to send', async () => {
    const { adapter, rowsSent } = await daemonWithTerminals(3)

    const targeted = await adapter.listProcesses({
      ptyIds: ['pty-0', 'x'.repeat(64 * 1024)],
      targetOwnerOnly: true
    })

    expect(targeted.map((terminal) => terminal.id)).toEqual(['pty-0'])
    expect(rowsSent()).toEqual([3])
  })

  it('skips relay enumeration on a targeted read and keeps relay counts on an untargeted read', async () => {
    const { adapter } = await daemonWithTerminals(3)
    const relayCounts = vi.spyOn(ProviderRelayHost.prototype, 'sessionCounts')

    const targeted = await adapter.listProcesses({ ptyIds: ['pty-1'], targetOwnerOnly: true })
    expect(targeted.map((terminal) => terminal.id)).toEqual(['pty-1'])
    expect(relayCounts).toHaveBeenCalledTimes(0)

    const census = await adapter.listSessionsAndRelays()
    expect(census.sessions).toHaveLength(3)
    expect(census.liveRelays).toBe(0)
    expect(relayCounts).toHaveBeenCalledTimes(1)
  })
})
