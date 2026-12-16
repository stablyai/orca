import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { getLocalPtyProvider, setLocalPtyProvider } from '../../../ipc/pty/provider/registry'
import * as launcher from '../../launch/daemon-out-of-process-launcher'
import { DaemonServer } from '../../server/daemon-server'
import { initDaemonPtyProvider } from './daemon-provider-init'
import { restartDaemon } from './daemon-provider-restart'
import {
  canStartDeferredDaemonForManualRestart,
  ensureDaemonPtyProviderInitialized,
  getDaemonProvider,
  registerDeferredDaemonProviderInitializer,
  shutdownDaemon
} from './daemon-provider-state'

it('keeps local shells on the fallback until a deferred restart passes PTY health', async () => {
  const fallback = getLocalPtyProvider()
  const checking = Promise.withResolvers<void>()
  const health = Promise.withResolvers<void>()
  const servers: DaemonServer[] = []
  const launch = vi
    .spyOn(launcher, 'createOutOfProcessLauncher')
    .mockImplementation((dir) => async (socketPath, tokenPath, pidPath, launchNonce) => {
      const first = servers.length === 0
      const server = new DaemonServer({
        socketPath,
        tokenPath,
        pidPath,
        launchNonce,
        hostTerminalLedgerDir: join(dir, 'terminals'),
        spawnSubprocess: () => {
          throw new Error('Unexpected session')
        },
        ptySpawnHealthCheck: async () => {
          if (first) {
            checking.resolve()
            await health.promise
          }
        }
      })
      servers.push(server)
      await server.start()
      return { launchNonce, shutdown: () => server.shutdown() }
    })
  try {
    registerDeferredDaemonProviderInitializer((ctx) => initDaemonPtyProvider(ctx.signal, ctx))
    const restart = restartDaemon()
    const demand = ensureDaemonPtyProviderInitialized()
    await Promise.race([checking.promise, restart])
    expect(getDaemonProvider()).toBeNull()
    expect(getLocalPtyProvider()).toBe(fallback)
    health.reject(new Error('PTY unavailable'))
    await expect(restart).rejects.toThrow('PTY unavailable')
    expect(await demand).toBeNull()
    expect(getDaemonProvider()).toBeNull()
    expect(getLocalPtyProvider()).toBe(fallback)
    expect(canStartDeferredDaemonForManualRestart()).toBe(true)
    await restartDaemon()
    expect(getLocalPtyProvider()).toBe(getDaemonProvider())
  } finally {
    health.resolve()
    launch.mockRestore()
    await shutdownDaemon()
    setLocalPtyProvider(fallback)
    await Promise.all(servers.map((server) => server.shutdown()))
  }
})
