import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate as nextMacrotask } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { fingerprintPluginConsent } from '../../../shared/plugins/approval/plugin-consent-fingerprint'
import {
  pluginManifestSchema,
  type PluginManifest
} from '../../../shared/plugins/manifest/plugin-manifest'
import { hashPluginTree } from '../artifacts/plugin-content-hash'
import { PluginContentVerifier } from '../artifacts/plugin-content-integrity'
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'
import type * as FsPromises from 'node:fs/promises'
import type * as ContainedArtifact from '../artifacts/plugin-contained-artifact'

type Deferred = { promise: Promise<void>; resolve: () => void }

const english = vi.hoisted(() => {
  const outcomes: ('fail' | 'real')[] = []
  return { outcomes, reads: 0 }
})
const artifacts = vi.hoisted(() => ({
  holds: new Map<string, { started: { resolve: () => void }; release: Promise<void> }>()
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  const readFile = (...args: Parameters<typeof actual.readFile>) => {
    const [path] = args
    if (typeof path === 'string' && /[\\/]i18n[\\/]locales[\\/]en\.json$/.test(path)) {
      english.reads += 1
      if (english.outcomes.shift() === 'fail') {
        return Promise.reject(new Error('ENOENT: English asset missing'))
      }
    }
    return actual.readFile(...args)
  }
  return { ...actual, readFile }
})

vi.mock('../artifacts/plugin-contained-artifact', async (importOriginal) => {
  const actual = await importOriginal<typeof ContainedArtifact>()
  return {
    ...actual,
    readContainedPluginArtifactText: async (rootDir: string, path: string, maxBytes: number) => {
      const hold = artifacts.holds.get(path)
      if (hold) {
        hold.started.resolve()
        await hold.release
      }
      return actual.readContainedPluginArtifactText(rootDir, path, maxBytes)
    }
  }
})

const VALID_PACK = JSON.stringify({ csv: { loadingCell: 'Carregando…' } })
const MALFORMED_PACK = '{"app": '
const VALID_THEME = JSON.stringify({
  base: 'dark',
  tokens: { '--background': '#000000', '--foreground': '#ffffff' }
})
const roots: string[] = []

function deferred(): Deferred {
  const { promise, resolve } = Promise.withResolvers<void>()
  return { promise, resolve }
}

function holdArtifact(path: string): { started: Promise<void>; release: () => void } {
  const started = deferred()
  const release = deferred()
  artifacts.holds.set(path, { started, release: release.promise })
  return { started: started.promise, release: release.resolve }
}

function manifest(id: string, files: Record<string, string>): PluginManifest {
  const packs = Object.keys(files).filter((path) => path.startsWith('locales/'))
  const themes = Object.keys(files).filter((path) => path.startsWith('themes/'))
  return pluginManifestSchema.parse({
    manifestVersion: 1,
    id,
    publisher: 'samples',
    name: id,
    version: '1.0.0',
    engines: { orca: '>=1.0.0' },
    pluginApi: 1,
    capabilities: [],
    contributes: {
      themes: themes.map((path, index) => ({ id: `theme${index}`, title: 'Theme', path })),
      languagePacks: packs.map((path) => ({
        locale: path.slice('locales/'.length, -'.json'.length),
        path
      }))
    }
  })
}

async function writePlugin(
  userDataPath: string,
  id: string,
  files: Record<string, string>
): Promise<{ pluginKey: string; manifest: PluginManifest; contentHash: string }> {
  const pluginManifest = manifest(id, files)
  const pluginKey = `samples.${id}`
  const pluginDir = join(userDataPath, 'plugins', pluginKey)
  const stagingDir = join(pluginDir, 'staging')
  for (const [path, text] of Object.entries({
    'orca-plugin.json': JSON.stringify(pluginManifest),
    ...files
  })) {
    await mkdir(join(stagingDir, path, '..'), { recursive: true })
    await writeFile(join(stagingDir, path), text)
  }
  const content = await hashPluginTree(stagingDir)
  if (!content.ok) {
    throw new Error(content.error)
  }
  await rename(stagingDir, join(pluginDir, content.hash))
  await writeFile(join(pluginDir, 'current'), content.hash)
  return { pluginKey, manifest: pluginManifest, contentHash: content.hash }
}

async function tempDir(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'orca-language-source-'))
  roots.push(root)
  return root
}

/** A: theme and valid pack; B: theme and malformed pack; C: broken theme that forces a rollback pass. */
async function createService() {
  const userDataPath = await tempDir()
  const plugins = await Promise.all([
    writePlugin(userDataPath, 'alpha', {
      'themes/dusk.json': VALID_THEME,
      'locales/pt-BR.json': VALID_PACK
    }),
    writePlugin(userDataPath, 'bravo', {
      'themes/dusk.json': VALID_THEME,
      'locales/de.json': MALFORMED_PACK
    }),
    writePlugin(userDataPath, 'charlie', { 'themes/dusk.json': 'not json' })
  ])
  const consents = Object.fromEntries(
    plugins.map((plugin) => [
      plugin.pluginKey,
      fingerprintPluginConsent(plugin.manifest, plugin.contentHash)
    ])
  )
  const { PluginService } = await import('../plugin-service')
  const service = new PluginService({
    userDataPath,
    hostVersion: '1.4.0',
    isPluginSystemEnabled: () => true,
    getDisabledPlugins: () => [],
    getPluginConsents: () => consents,
    getDevPluginPaths: () => []
  })
  services.push(service)
  return service
}

const services: { dispose: () => Promise<void> }[] = []
let warn: MockInstance<typeof console.warn>

function unavailableWarnings(): number {
  return warn.mock.calls.filter(([message]) =>
    String(message).includes('language packs unavailable')
  ).length
}

beforeEach(() => {
  vi.resetModules()
  english.outcomes = []
  english.reads = 0
  artifacts.holds.clear()
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(async () => {
  await Promise.all(services.splice(0).map((service) => service.dispose()))
  vi.restoreAllMocks()
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('language packs when the English source is unavailable', () => {
  it('withholds registrations without blaming valid plugins, then recovers on the next refresh', async () => {
    const service = await createService()
    const languageReconcile = vi.spyOn(service.contentPacks.languagePacks, 'reconcile')
    english.outcomes = ['fail']

    await service.initialize()

    expect(languageReconcile.mock.calls.length).toBeGreaterThanOrEqual(2)
    expect(english.reads).toBe(1)
    expect(unavailableWarnings()).toBe(1)
    expect(service.contentPacks.languagePacks.list()).toEqual([])
    expect(service.contentPacks.error('samples.alpha')).toBeNull()
    expect(service.findApprovedPlugin('samples.alpha')).not.toBeNull()
    expect(
      service.contentPacks.themes.list().some((theme) => theme.pluginKey === 'samples.alpha')
    ).toBe(true)
    expect(service.contentPacks.error('samples.bravo')).toContain(
      'language pack "de" language pack must contain one JSON object'
    )
    expect(service.findApprovedPlugin('samples.bravo')).toBeNull()
    expect(
      service.contentPacks.themes.list().some((theme) => theme.pluginKey === 'samples.bravo')
    ).toBe(false)
    expect(service.contentPacks.error('samples.charlie')).not.toBeNull()

    const { createOrcaI18n } = await import('../../../shared/i18n/orca-i18n-instance')
    const i18n = createOrcaI18n({ loadCatalog: () => undefined, englishResources: {} })
    i18n.setPluginLanguagePacks(service.contentPacks.languagePacks.list())
    expect(i18n.resolveResourceLanguage('plugin:samples.alpha/pt-BR')).toBe('en')

    const publishedCounts: number[] = []
    service.onChanged((event) => {
      if (event.contentPacksChanged) {
        publishedCounts.push(service.contentPacks.languagePacks.list().length)
      }
    })
    await service.refresh()

    expect(english.reads).toBe(2)
    expect(unavailableWarnings()).toBe(1)
    expect(service.contentPacks.languagePacks.list().map((pack) => pack.id)).toEqual([
      'plugin:samples.alpha/pt-BR'
    ])
    expect(service.contentPacks.error('samples.bravo')).toContain('language pack "de"')
    expect(publishedCounts[0]).toBe(1)
  })

  it('retries a failed direct reconcile and caches the success', async () => {
    const { PluginLanguagePackRegistry } = await import('./plugin-language-pack-registry')
    const rootDir = await tempDir()
    await mkdir(join(rootDir, 'locales'))
    await writeFile(join(rootDir, 'locales', 'pt-BR.json'), VALID_PACK)
    const plugin = directPlugin(rootDir, ['locales/pt-BR.json'])
    const registry = new PluginLanguagePackRegistry(acceptingVerifier)
    english.outcomes = ['fail']

    await registry.reconcile([plugin], () => true)
    expect(registry.list()).toEqual([])
    expect(registry.error(plugin.pluginKey)).toBeNull()
    expect(english.reads).toBe(1)

    await registry.reconcile([plugin], () => true)
    expect(registry.list()).toHaveLength(1)
    expect(english.reads).toBe(2)

    await registry.reconcile([plugin], () => true)
    expect(registry.list()).toHaveLength(1)
    expect(english.reads).toBe(2)
    expect(unavailableWarnings()).toBe(1)
  })
})

class AcceptingVerifier extends PluginContentVerifier {
  override async verify(): Promise<void> {}
}

const acceptingVerifier = new AcceptingVerifier()

function directPlugin(rootDir: string, packPaths: string[]): ValidDiscoveredPlugin {
  return {
    pluginKey: 'samples.direct',
    rootDir,
    manifest: manifest('direct', Object.fromEntries(packPaths.map((path) => [path, '']))),
    consentFingerprint: 'fingerprint',
    contentHash: null,
    isDev: false
  }
}

describe('reconcile owns all started work until it settles', () => {
  async function malformedPlugin(order: string[]): Promise<ValidDiscoveredPlugin> {
    const rootDir = await tempDir()
    await mkdir(join(rootDir, 'locales'))
    for (const path of order) {
      await writeFile(join(rootDir, path), MALFORMED_PACK)
    }
    return directPlugin(rootDir, order)
  }

  async function settlesOnlyAfterRelease(heldPath: string, plugin: ValidDiscoveredPlugin) {
    const { PluginLanguagePackRegistry } = await import('./plugin-language-pack-registry')
    const registry = new PluginLanguagePackRegistry(acceptingVerifier)
    const held = holdArtifact(heldPath)
    // String-literal element access keeps the private options' real types for this observation.
    const loadOptions = registry['options']
    const load = loadOptions.load
    const rejected: string[] = []
    loadOptions.load = (target, contribution) =>
      load(target, contribution).catch((error: unknown) => {
        rejected.push(contribution.path)
        throw error
      })
    let settled = false
    const reconciled = registry
      .reconcile([plugin], () => true)
      .finally(() => {
        settled = true
      })
    await held.started
    await vi.waitFor(() => expect(rejected).toHaveLength(1))
    for (let turn = 0; turn < 5; turn += 1) {
      await nextMacrotask()
    }
    expect(settled).toBe(false)
    held.release()
    await reconciled
    expect(rejected).toHaveLength(2)
    return registry.error(plugin.pluginKey)
  }

  it('drains a held sibling contribution before the plugin settles with the first failure', async () => {
    const plugin = await malformedPlugin(['locales/de.json', 'locales/fr.json'])
    expect(await settlesOnlyAfterRelease('locales/fr.json', plugin)).toContain('language pack "de"')
  })

  it('reports the earliest failure, not the first in declaration order', async () => {
    const plugin = await malformedPlugin(['locales/fr.json', 'locales/de.json'])
    expect(await settlesOnlyAfterRelease('locales/fr.json', plugin)).toContain('language pack "de"')
  })

  it('keeps the queue and reconcile ownership until a held language pass finishes', async () => {
    const service = await createService()
    const events: string[] = []
    const families = service.contentPacks
    vi.spyOn(families.themes, 'reconcile').mockRejectedValueOnce(new Error('theme family exploded'))
    const languageReconcile = families.languagePacks.reconcile.bind(families.languagePacks)
    vi.spyOn(families.languagePacks, 'reconcile').mockImplementation(async (...args) => {
      try {
        await languageReconcile(...args)
      } finally {
        events.push('language-settled')
      }
    })
    const endReconcile = families.languagePacks.endReconcile.bind(families.languagePacks)
    vi.spyOn(families.languagePacks, 'endReconcile').mockImplementation(() => {
      events.push('end-reconcile')
      endReconcile()
    })
    const outerReconcile = families.reconcile.bind(families)
    let outerCalls = 0
    vi.spyOn(families, 'reconcile').mockImplementation(async (...args) => {
      outerCalls += 1
      events.push(`outer-${outerCalls}`)
      return outerReconcile(...args)
    })
    const held = holdArtifact('locales/pt-BR.json')

    let firstSettled = false
    const first = service.refresh().finally(() => {
      firstSettled = true
    })
    const second = service.refresh()
    await held.started
    for (let turn = 0; turn < 5; turn += 1) {
      await nextMacrotask()
    }
    expect(firstSettled).toBe(false)
    expect(events).toEqual(['outer-1'])

    held.release()
    await expect(first).rejects.toThrow('theme family exploded')
    await second
    expect(events.indexOf('language-settled')).toBeLessThan(events.indexOf('end-reconcile'))
    expect(events.indexOf('end-reconcile')).toBeLessThan(events.indexOf('outer-2'))
  })
})
