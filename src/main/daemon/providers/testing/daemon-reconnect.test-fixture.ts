import { join } from 'node:path'
import { expect, vi } from 'vitest'
import { getLocalPtyProvider, setLocalPtyProvider } from '../../../providers/pty/registry'
import { DaemonEndpointOwnershipError } from '../../launch/daemon-endpoint-adoption'
import * as launcher from '../../launch/daemon-out-of-process-launcher'
import { getDaemonRuntimeDir } from '../../launch/daemon-launch-paths'
import {
  getDaemonPidPath,
  getDaemonSocketPath,
  getDaemonTokenPath
} from '../../launch/daemon-spawner'
import { PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import { DaemonClient } from '../../transport/client/daemon-client'
import { DaemonServer } from '../../server/daemon-server'
import { DegradedDaemonPtyProvider } from '../routing/degraded-daemon-pty-provider'
import { getDaemonProvider } from '../lifecycle/daemon-provider-state'
import {
  createRecordingMockSubprocess,
  mockLocalShellSpawn
} from './daemon-pty-adapter-harness.test-fixture'

export async function serveDaemon(
  servers: DaemonServer[],
  protocolVersion: number,
  launchNonce: string
): Promise<void> {
  const dir = getDaemonRuntimeDir()
  const server = new DaemonServer({
    protocolVersion,
    socketPath: getDaemonSocketPath(dir, protocolVersion),
    tokenPath: getDaemonTokenPath(dir, protocolVersion),
    pidPath: getDaemonPidPath(dir, protocolVersion),
    launchNonce,
    hostTerminalLedgerDir: join(dir, `terminals-${protocolVersion}`),
    spawnSubprocess: () => createRecordingMockSubprocess(),
    ptySpawnHealthCheck: async () => {}
  })
  servers.push(server)
  await server.start()
}

export async function checkPreservedReconnect(state: 'unavailable' | 'degraded' | 'restoring') {
  const { startOrcadDaemon, stopOrcadDaemon } =
    await import('../../../orcad/daemon/orcad-daemon-supervision')
  const dir = getDaemonRuntimeDir()
  const fallback = getLocalPtyProvider()
  const servers: DaemonServer[] = []
  const client = new DaemonClient({
    socketPath: getDaemonSocketPath(dir),
    tokenPath: getDaemonTokenPath(dir)
  })
  const size = { cols: 80, rows: 24 }
  const older = new DaemonClient({
    protocolVersion: PROTOCOL_VERSION - 1,
    socketPath: getDaemonSocketPath(dir, PROTOCOL_VERSION - 1),
    tokenPath: getDaemonTokenPath(dir, PROTOCOL_VERSION - 1)
  })
  // Exercise the local provider without depending on the test runner's native PTY or login shell.
  const shell = createRecordingMockSubprocess()
  const sessionId = state === 'restoring' ? 'restore-terminal' : undefined
  const resume = sessionId ? Promise.withResolvers<void>() : undefined
  using _spawn = mockLocalShellSpawn(shell, size, resume?.promise)
  let silent = true
  const createLauncher = launcher.createOutOfProcessLauncher
  using _launch = vi.spyOn(launcher, 'createOutOfProcessLauncher').mockImplementation((...args) => {
    const launch = createLauncher(...args)
    return (options) => {
      if (silent) {
        throw new DaemonEndpointOwnershipError('The running daemon did not answer')
      }
      return launch(options)
    }
  })
  vi.stubEnv('ORCA_SERVE_PRESERVE_DAEMON_WORK', '1')
  try {
    await serveDaemon(servers, PROTOCOL_VERSION, 'kept')
    await client.ensureConnected()
    await client.request('createOrAttach', { ...size, sessionId: 'kept-terminal' })
    if (sessionId) {
      await client.request('createOrAttach', { ...size, sessionId })
    } else if (state === 'degraded') {
      await serveDaemon(servers, PROTOCOL_VERSION - 1, 'older')
      await older.ensureConnected()
      await older.request('createOrAttach', { ...size, sessionId: 'older-terminal' })
    }
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const startup = sessionId ? 'unavailable' : state
    await expect(startOrcadDaemon()).resolves.toMatchObject({ state: startup })
    const installed = getDaemonProvider()
    if (state === 'degraded' && installed instanceof DegradedDaemonPtyProvider) {
      // The preserved daemon is reachable only at the endpoint returned on adoption.
      installed.getCurrentAdapter().followSocket(join(dir, 'stale.sock'))
    }
    const pending = getLocalPtyProvider().spawn({ ...size, cwd: dir, sessionId })
    expect(getLocalPtyProvider().getPtyAvailability?.('kept-terminal')).toBe(false)
    if (!sessionId) {
      expect(getLocalPtyProvider().getPtyAvailability?.((await pending).id)).toBe(true)
    }
    silent = false
    await vi.advanceTimersByTimeAsync(5_000)
    vi.useRealTimers()
    await vi.waitFor(() =>
      expect(getLocalPtyProvider().getPtyAvailability?.('kept-terminal')).toBe(true)
    )
    const provider = getLocalPtyProvider()
    resume?.resolve()
    const local = await pending
    if (state === 'degraded') {
      expect(provider).toBe(installed)
      await expect(
        provider.spawn({ ...size, sessionId: 'older-terminal', attachOnly: true })
      ).resolves.toMatchObject({ isReattach: true })
    }
    await expect(
      provider.spawn({ ...size, sessionId: 'kept-terminal', attachOnly: true })
    ).resolves.toMatchObject({ isReattach: true })
    expect(provider.getPtyAvailability?.(local.id)).toBe(true)
    await provider.attach(local.id)
    await expect(
      provider.spawn({ ...size, sessionId: local.id, attachOnly: true })
    ).resolves.toMatchObject({ isReattach: true, incarnationId: local.incarnationId })
    expect(provider.write(local.id, '\r')).toBe(true)
    expect(shell.writes).toContain('\r')
    await provider.spawn({ ...size, sessionId: 'after-reconnect', isNewSession: true })
    await expect(client.request('listSessions', undefined)).resolves.toMatchObject({
      sessions: expect.arrayContaining([
        expect.objectContaining({ sessionId: 'after-reconnect', isAlive: true })
      ])
    })
    await expect(provider.listProcesses()).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: local.id }),
        expect.objectContaining({ id: 'kept-terminal' })
      ])
    )
  } finally {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    shell.kill()
    await stopOrcadDaemon()
    older.disconnect()
    client.disconnect()
    setLocalPtyProvider(fallback)
    await Promise.all(servers.map((server) => server.shutdown()))
  }
}
