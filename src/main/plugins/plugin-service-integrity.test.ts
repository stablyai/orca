import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PluginContentVerifier } from './artifacts/plugin-content-integrity'
import { PluginService } from './plugin-service'
import { installTestPlugin, type InstalledTestPlugin } from './plugin-service.test-fixture'
import type { PluginWorkerFactory } from './workers/worker-supervision/plugin-worker-startup'
import { listPluginsForClients } from './discovery/plugin-client-list'
import type * as PluginContainedArtifact from './artifacts/plugin-contained-artifact'

const artifactResolution = vi.hoisted(() => {
  const state: { hold: { entered: () => void; release: Promise<void> } | null } = { hold: null }
  return state
})

vi.mock('./artifacts/plugin-contained-artifact', async (importOriginal) => {
  const actual = await importOriginal<typeof PluginContainedArtifact>()
  return {
    ...actual,
    resolveContainedPluginArtifact: async (
      ...args: Parameters<typeof actual.resolveContainedPluginArtifact>
    ) => {
      const hold = artifactResolution.hold
      if (hold) {
        artifactResolution.hold = null
        hold.entered()
        await hold.release
      }
      return actual.resolveContainedPluginArtifact(...args)
    }
  }
})

const roots: string[] = []

async function createInstalledPlugin(options: {
  worker: boolean
}): Promise<InstalledTestPlugin & { userDataPath: string }> {
  const userDataPath = await mkdtemp(join(tmpdir(), 'orca-plugin-service-integrity-'))
  roots.push(userDataPath)
  const plugin = await installTestPlugin(
    userDataPath,
    {
      id: 'demo',
      name: 'Demo',
      ...(options.worker ? { main: 'worker.js' } : {}),
      contributes: {
        panels: [{ id: 'panel', title: 'Panel', entry: 'panel.html' }],
        commands: options.worker ? [{ id: 'run', title: 'Run' }] : [],
        events: []
      }
    },
    {
      'panel.html': '<h1>Panel</h1>',
      'payload.txt': 'original',
      ...(options.worker ? { 'worker.js': 'export default async function () {}' } : {})
    }
  )
  return { ...plugin, userDataPath }
}

function createService(
  plugin: Awaited<ReturnType<typeof createInstalledPlugin>>,
  workerFactory?: PluginWorkerFactory,
  getDisabledPlugins = (): string[] => []
): PluginService {
  return new PluginService({
    userDataPath: plugin.userDataPath,
    hostVersion: '1.4.0',
    isPluginSystemEnabled: () => true,
    getDisabledPlugins,
    getPluginConsents: () => ({ [plugin.pluginKey]: plugin.consentFingerprint }),
    getDevPluginPaths: () => [],
    workerFactory
  })
}

afterEach(async () => {
  artifactResolution.hold = null
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('PluginService content verification on load', () => {
  it('does not share an in-flight verification across same-key content revisions', async () => {
    const oldPlugin = await createInstalledPlugin({ worker: false })
    const newPlugin = await createInstalledPlugin({ worker: false })
    await writeFile(join(oldPlugin.rootDir, 'payload.txt'), 'tampered old revision')
    const verifier = new PluginContentVerifier()

    const oldVerification = verifier.verify({
      pluginKey: oldPlugin.pluginKey,
      rootDir: oldPlugin.rootDir,
      contentHash: basename(oldPlugin.rootDir)
    })
    const newVerification = verifier.verify({
      pluginKey: newPlugin.pluginKey,
      rootDir: newPlugin.rootDir,
      contentHash: basename(newPlugin.rootDir)
    })

    await expect(oldVerification).rejects.toThrow('integrity verification')
    await expect(newVerification).resolves.toBeUndefined()
  })

  it('detects tampering on the first panel load after discovery', async () => {
    const plugin = await createInstalledPlugin({ worker: false })
    const service = createService(plugin)
    await service.initialize()
    expect(service.findValidPlugin(plugin.pluginKey)).not.toBeNull()

    await writeFile(join(plugin.rootDir, 'payload.txt'), 'tampered after discovery')

    await expect(service.panels.readEntry(plugin.pluginKey, 'panel')).resolves.toBeNull()
    await service.dispose()
  })

  it('detects tampering on a later panel load after a successful first load', async () => {
    const plugin = await createInstalledPlugin({ worker: false })
    const service = createService(plugin)
    await service.initialize()
    await expect(service.panels.readEntry(plugin.pluginKey, 'panel')).resolves.not.toBeNull()

    await writeFile(join(plugin.rootDir, 'payload.txt'), 'tampered after first load')

    await expect(service.panels.readEntry(plugin.pluginKey, 'panel')).resolves.toBeNull()
    await service.dispose()
  })

  it('blocks a worker fork when installed content changed after discovery', async () => {
    const plugin = await createInstalledPlugin({ worker: true })
    const workerFactory = vi.fn<PluginWorkerFactory>()
    const service = createService(plugin, workerFactory)
    await service.initialize()
    await writeFile(join(plugin.rootDir, 'payload.txt'), 'tampered after discovery')

    await expect(service.invokeCommand(plugin.pluginKey, 'run')).rejects.toThrow(
      'integrity verification'
    )
    expect(service.activationError(plugin.pluginKey)).toContain('integrity verification')
    await service.dispose()
  })
})

describe('PluginService worker activation errors', () => {
  it('clears a first activation invalidated while its entry is being resolved', async () => {
    const plugin = await createInstalledPlugin({ worker: true })
    let disabled: string[] = []
    const service = createService(plugin, undefined, () => disabled)
    await service.initialize()
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    artifactResolution.hold = {
      entered: () => entered.resolve(),
      release: release.promise
    }
    const invoke = service.invokeCommand(plugin.pluginKey, 'run')
    const settled = invoke.catch(() => undefined)
    try {
      await entered.promise
      disabled = [plugin.pluginKey]
      await service.reconcileActivationState()
      release.resolve()
      await expect(invoke).rejects.toThrow('is no longer approved')
      expect(service.workerState(plugin.pluginKey).state).toBe('inactive')

      disabled = []
      await service.reconcileActivationState()
      expect(
        (await listPluginsForClients(service)).find((p) => p.pluginKey === plugin.pluginKey)
      ).toMatchObject({ status: 'idle' })
      expect(service.activationError(plugin.pluginKey)).toBeNull()
    } finally {
      release.resolve()
      await settled
      await service.dispose()
    }
  })

  it('does not keep a cancelled activation as a sticky error', async () => {
    const plugin = await createInstalledPlugin({ worker: true })
    const workerFactory = vi.fn<PluginWorkerFactory>(
      (options) =>
        new Promise((_resolve, reject) => {
          options.signal.addEventListener('abort', () => reject(new Error('aborted')), {
            once: true
          })
        })
    )
    const service = createService(plugin, workerFactory)
    await service.initialize()

    const invoke = service.invokeCommand(plugin.pluginKey, 'run')
    const settled = invoke.catch(() => undefined)
    await vi.waitFor(() => expect(workerFactory).toHaveBeenCalled())
    await service.deactivatePlugin(plugin.pluginKey)
    await settled

    await expect(invoke).rejects.toThrow('plugin worker activation was cancelled')
    expect(service.activationError(plugin.pluginKey)).toBeNull()
    await service.dispose()
  })
})
