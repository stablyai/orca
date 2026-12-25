import '../../pty-subprocess/testing/mock-descendant-sweep'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { LocalPtyProvider } from '../../../providers/local-pty/local-pty-provider'
import { getDaemonSocketPath } from '../../launch/daemon-spawner'
import { DaemonServer } from '../../server/daemon-server'
import { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import { createRecordingMockSubprocess } from '../testing/daemon-pty-adapter-harness.test-fixture'
import { DegradedDaemonPtyProvider } from './degraded-daemon-pty-provider'
import { DEGRADED_DAEMON_RECOVERY_RETRY_MS } from './degraded-daemon-fresh-spawn-routing'

let dir: string
let daemon: DaemonServer
let current: DaemonPtyAdapter
let provider: DegradedDaemonPtyProvider
const respawn = vi.fn<(reason: string) => Promise<void>>()

async function startDaemon(): Promise<DaemonServer> {
  const server = new DaemonServer({
    socketPath: getDaemonSocketPath(dir),
    tokenPath: join(dir, 'test.token'),
    spawnSubprocess: () => createRecordingMockSubprocess()
  })
  await server.start()
  return server
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  dir = mkdtempSync(join(tmpdir(), 'orca-degraded-'))
  daemon = await startDaemon()
  const kept = daemon
  respawn.mockReset().mockImplementation(async () => {
    await kept.shutdown()
    daemon = await startDaemon()
  })
  current = new DaemonPtyAdapter({
    socketPath: getDaemonSocketPath(dir),
    tokenPath: join(dir, 'test.token'),
    respawn
  })
  provider = new DegradedDaemonPtyProvider({
    current,
    legacy: [],
    fallback: new LocalPtyProvider(),
    probeCurrentDaemonSpawn: async () => (daemon === kept ? 'cannot-spawn' : 'healthy')
  })
})

afterEach(async () => {
  provider.dispose()
  await daemon.shutdown()
  rmSync(dir, { recursive: true, force: true })
  vi.useRealTimers()
})

it('replaces a daemon that cannot start terminals only after its last session ends', async () => {
  const { id } = await current.spawn({ cols: 80, rows: 24, isNewSession: true })
  await provider.discoverDaemonSessions()

  await expect(provider.recoverFreshSpawnRouting()).resolves.toBe(false)
  expect(respawn).not.toHaveBeenCalled()
  await expect(current.probePtyLiveness(id)).resolves.toBe(true)

  await provider.shutdown(id, { immediate: true })
  vi.advanceTimersByTime(DEGRADED_DAEMON_RECOVERY_RETRY_MS)

  await expect(provider.recoverFreshSpawnRouting()).resolves.toBe(true)
  expect(respawn.mock.calls).toEqual([['failed_health_check']])
  const fresh = await provider.spawn({ cols: 80, rows: 24, isNewSession: true })
  await expect(current.probePtyLiveness(fresh.id)).resolves.toBe(true)
})

it('keeps a daemon whose sessions cannot be counted', async () => {
  await daemon.shutdown()

  await expect(provider.recoverFreshSpawnRouting()).resolves.toBe(false)
  expect(respawn).not.toHaveBeenCalled()
})
