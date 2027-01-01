import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PluginContentVerifier } from './artifacts/plugin-content-integrity'
import { PluginService } from './plugin-service'
import { installTestPlugin, type InstalledTestPlugin } from './plugin-service.test-fixture'
import type { PluginWorkerFactory } from './workers/worker-supervision/plugin-worker-startup'
import type * as PluginContainedArtifact from './artifacts/plugin-contained-artifact'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { testPluginManifest } from './plugin-service.test-fixture'
import { PluginLanguagePackRegistry } from './contributions/plugin-language-pack-registry'
import { hashPluginTree } from './artifacts/plugin-content-hash'
import type { ValidDiscoveredPlugin } from './discovery/plugin-discovery'
import type { PluginLockEntry } from '#shared/plugins/installation/plugin-install-lockfile'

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
  vi.restoreAllMocks()
  artifactResolution.hold = null
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('PluginService content verification on load', () => {
  it('binds language attribution to the consumed snapshot and refreshes provenance each pass', async () => {
    const userDataPath = await mkdtemp(join(tmpdir(), 'orca-language-integrity-'))
    roots.push(userDataPath)
    const fields = {
      id: 'languages',
      contributes: { languagePacks: [{ locale: 'fr', path: 'fr.json' }] }
    }
    const installed = await installTestPlugin(userDataPath, fields, { 'fr.json': '{}' })
    const manifestBytes = await readFile(join(installed.rootDir, 'orca-plugin.json'))
    const plugin: ValidDiscoveredPlugin = {
      ...installed,
      manifest: testPluginManifest(fields),
      isDev: false,
      manifestDigest: createHash('sha256').update(manifestBytes).digest('hex')
    }
    let entry: PluginLockEntry | null = {
      pluginKey: plugin.pluginKey,
      version: '1.0.0',
      source: { kind: 'bundled', bundleId: plugin.pluginKey },
      resolvedCommit: null,
      contentHash: installed.contentHash,
      consentFingerprint: installed.consentFingerprint,
      installedAt: 0
    }
    const verifier = new PluginContentVerifier()
    const registry = new PluginLanguagePackRegistry(verifier, async () => entry)
    await registry.reconcile([plugin], () => true)
    expect(registry.list().map((pack) => pack.official)).toEqual([true])

    entry = null
    await registry.reconcile([plugin], () => true)
    expect(registry.list().map((pack) => pack.official)).toEqual([undefined])

    entry = {
      pluginKey: plugin.pluginKey, version: '1.0.0',
      source: { kind: 'bundled', bundleId: plugin.pluginKey }, resolvedCommit: null,
      contentHash: installed.contentHash, consentFingerprint: installed.consentFingerprint,
      installedAt: 0
    }
    await registry.reconcile([{ ...plugin, manifestDigest: 'stale' }], () => true)
    expect(registry.list().map((pack) => pack.official)).toEqual([undefined])

    const verify = verifier.verify.bind(verifier)
    vi.spyOn(verifier, 'verify').mockImplementation(async (candidate) => {
      const evidence = await verify(candidate)
      await writeFile(join(installed.rootDir, 'fr.json'), '{ }')
      return evidence
    })
    await registry.reconcile([plugin], () => true)
    expect(registry.list().map((pack) => pack.official)).toEqual([undefined])
    vi.restoreAllMocks()
    await registry.reconcile([plugin], () => true)
    expect(registry.list()).toEqual([])
  })

  it('shares only language-target evidence without changing the aggregate identity', async () => {
    const userDataPath = await mkdtemp(join(tmpdir(), 'orca-language-evidence-'))
    roots.push(userDataPath)
    const fields = {
      id: 'mixed',
      contributes: { languagePacks: [{ locale: 'fr', path: 'fr.json' }] }
    }
    const installed = await installTestPlugin(userDataPath, fields, {
      'fr.json': '{}', 'unrelated.txt': 'not a translation'
    })
    const plugin = { ...installed, isDev: false, manifest: testPluginManifest(fields) }
    const verifier = new PluginContentVerifier()
    const [first, second] = await Promise.all([verifier.verify(plugin), verifier.verify(plugin)])
    expect(first).toBe(second)
    expect([...first!.keys()].sort()).toEqual(['fr.json', 'orca-plugin.json'])
    const all = new Map<string, string>()
    expect(await hashPluginTree(plugin.rootDir, { fileDigests: all })).toMatchObject({
      ok: true, hash: installed.contentHash
    })
    expect([...all.keys()].sort()).toEqual(['fr.json', 'orca-plugin.json', 'unrelated.txt'])
    expect(first!.get('fr.json')).toBe('44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a')
    await expect(verifier.verify({ ...plugin, isDev: true })).resolves.toBeNull()
  })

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
