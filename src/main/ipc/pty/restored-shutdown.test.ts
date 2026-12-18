import { afterEach, expect, it } from 'vitest'
import { DaemonPtyAdapter } from '../../daemon/providers/adapter/daemon-pty-adapter'
import { DaemonPtyRouter } from '../../daemon/providers/routing/daemon-pty-router'
import { DegradedDaemonPtyProvider } from '../../daemon/providers/routing/degraded-daemon-pty-provider'
import {
  getRuntimeDesktopSurface,
  setRuntimeDesktopSurface
} from '../../runtime/construction/runtime-desktop-surface'
import { LocalPtyProvider } from '../../providers/local-pty/local-pty-provider'
import { attach, cleanup, id } from './lazy-pty-test-harness'
import { rebindLocalProviderListeners } from './provider/listener-lifecycle'
import { ptyIncarnationById, ptyOwnership } from './provider/ownership-state'
import { setLocalPtyProvider } from './provider/registry'

afterEach(cleanup)

it.each(['router', 'degraded'])(
  'only the saved incarnation can disambiguate a restored close on %s',
  async (mode) => {
    const gate = Promise.withResolvers<void>()
    const { main, ipc, exits, controller } = await attach({
      awaitLocalPtyProviderStartup: () => gate.promise
    })
    ptyOwnership.delete(id)
    const fallback = new LocalPtyProvider()
    setLocalPtyProvider(fallback)
    const current = new DaemonPtyAdapter({ socketPath: 'current', tokenPath: 'unused' })
    const legacy = new DaemonPtyAdapter({ socketPath: 'legacy', tokenPath: 'unused' })
    const live = new Set(['A', 'B'])
    for (const [adapter, incarnationId] of [
      [current, 'A'],
      [legacy, 'B']
    ] as const) {
      adapter.listProcesses = async () =>
        live.has(incarnationId) ? [{ id, incarnationId, title: '', cwd: '' }] : []
      adapter.shutdown = async () => {
        live.delete(incarnationId)
      }
    }
    const close = () => ipc.invokeFrom(main.webContents, 'pty:kill', { id })
    const first = close()
    const provider =
      mode === 'router'
        ? new DaemonPtyRouter({ current, legacy: [legacy] })
        : new DegradedDaemonPtyProvider({ current, legacy: [legacy], fallback })
    try {
      await (provider instanceof DaemonPtyRouter
        ? provider.discoverLegacySessions()
        : provider.discoverDaemonSessions())
      setLocalPtyProvider(provider, 'startup')
      rebindLocalProviderListeners()
      gate.resolve()
      await expect(first).rejects.toThrow('owner could not be verified')
      setRuntimeDesktopSurface({ ...getRuntimeDesktopSurface(), isResourceViewVisible: () => true })
      await ipc.invokeFrom(
        main.webContents,
        'pty:listSessions',
        { connectionId: null, includeUnrouted: true },
        { resourceManagerView: true }
      )
      expect(ptyOwnership.has(id)).toBe(false)
      await expect(close()).rejects.toThrow('owner could not be verified')
      ptyOwnership.set(id, 'local')
      expect(await controller.stopAndWait!(id)).toBe(false)
      expect([...live]).toEqual(['A', 'B'])
      expect(exits).toEqual([])
      ptyIncarnationById.set(id, 'B')
      await close()
      expect([...live]).toEqual(['A'])
      expect(exits).toEqual([-1])
    } finally {
      setRuntimeDesktopSurface(null)
      provider.dispose()
    }
  }
)
