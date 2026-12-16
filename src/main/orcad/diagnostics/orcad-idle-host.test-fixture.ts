import { vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import {
  ensureDaemonSocketDir,
  shortDaemonSocketDir
} from '../../daemon/endpoint/publication/daemon-socket-endpoint-path'
import { dirname, join } from 'node:path'
import { trackManagedProviderRelayOwnership } from '../../provider-relay/provider-relay-ownership'
import { installDaemonProvider } from '../../daemon/providers/lifecycle/daemon-provider-state'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import {
  DaemonSpawner,
  getDaemonPidPath,
  type DaemonLauncher
} from '../../daemon/launch/daemon-spawner'
import {
  holdDaemonAdoptionLease,
  releaseDaemonAdoptionLease,
  takeDaemonAdoptionLeaseRelease
} from '../../daemon/launch/daemon-endpoint-adoption'
import { DaemonPtyAdapter } from '../../daemon/providers/adapter/daemon-pty-adapter'
import * as paths from '../../daemon/launch/daemon-launch-paths'
export async function idleHost(cleanups: (() => Promise<void>)[]) {
  const runtimeDir = await mkdtemp(join(tmpdir(), 'orca-exit-'))
  const release = trackManagedProviderRelayOwnership()
  cleanups.unshift(
    async () => release(),
    () => rm(runtimeDir, { recursive: true, force: true })
  )
  vi.spyOn(paths, 'getDaemonRuntimeDirPath').mockReturnValue(runtimeDir)
  const pidPath = getDaemonPidPath(runtimeDir)
  const launcher: DaemonLauncher = async (socketPath, tokenPath, _, nonce) => {
    ensureDaemonSocketDir(socketPath)
    const dir = dirname(socketPath)
    if (process.getuid && dir === shortDaemonSocketDir(runtimeDir, process.getuid())) {
      cleanups.unshift(() => rm(dir, { recursive: true, force: true }))
    }
    const child = fork(
      fileURLToPath(new URL('../daemon/orcad-census-child.test-fixture.ts', import.meta.url)),
      [socketPath, tokenPath, pidPath, nonce!],
      { execArgv: ['--import', 'tsx'] }
    )
    const done = once(child, 'exit')
    const shutdown = async () => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL')
      }
      await done
    }
    cleanups.unshift(shutdown)
    await Promise.race([
      once(child, 'message'),
      done.then(() => {
        throw new Error('Census child failed to start')
      })
    ])
    return holdDaemonAdoptionLease({ shutdown }, { socketPath, tokenPath, pidPath })
  }
  const spawner = new DaemonSpawner({ runtimeDir, launcher })
  const info = await spawner.ensureRunning()
  const adapter = new DaemonPtyAdapter({
    ...info,
    pidPath,
    runtimeDir,
    respawn: async () => {
      spawner.resetHandle()
      await spawner.ensureRunning()
      return takeDaemonAdoptionLeaseRelease(spawner.getHandle())
    }
  })
  await adapter.establishLifecycleLease()
  const handle = spawner.getHandle()!
  releaseDaemonAdoptionLease(handle)
  installDaemonProvider(spawner, adapter)
  const client = adapter.getProviderRelayClient()!
  const identity = adapter.getDaemonIdentity()!
  const disconnected = new Promise<void>((resolve) => client.onDisconnected(resolve))
  return {
    adapter,
    spawner,
    client,
    identity,
    pidPath,
    ...info,
    successor: () => new DaemonSpawner({ runtimeDir, launcher }),
    kill: async () => {
      const connected = client.isConnected()
      await handle.shutdown()
      if (connected) {
        await disconnected
      }
    }
  }
}
