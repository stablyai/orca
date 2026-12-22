import { existsSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { isProtectedPluginTranslationPath } from '../../../shared/plugins/artifacts/plugin-language-pack-artifact'
import { mergeLocaleOverlay } from '../../../shared/quibo/locale-overlay'
import { pluginManifestSchema } from '../../../shared/plugins/manifest/plugin-manifest'
import { PluginContentVerifier } from '../artifacts/plugin-content-integrity'
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'
import type * as FsPromises from 'node:fs/promises'

const ENGLISH_PATH = resolve('src/renderer/src/i18n/locales/en.json')
const QUIBO_ENGLISH_PATH = resolve('src/renderer/src/i18n/quibo/en.json')

const english = vi.hoisted(() => {
  const texts: (string | null)[] = []
  const paths: string[] = []
  return { texts, paths }
})

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  const readFile = (...args: Parameters<typeof actual.readFile>) => {
    const [path] = args
    if (typeof path === 'string' && /[\\/]i18n[\\/]locales[\\/]en\.json$/.test(path)) {
      english.paths.push(path)
      const text = english.texts.shift()
      if (text != null) {
        return Promise.resolve(text)
      }
    }
    return actual.readFile(...args)
  }
  return { ...actual, readFile }
})

const roots: string[] = []
class AcceptingVerifier extends PluginContentVerifier {
  override async verify(): Promise<void> {}
}

const acceptingVerifier = new AcceptingVerifier()

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function leafPaths(node: Record<string, unknown>, prefix = ''): [string, string][] {
  return Object.entries(node).flatMap(([key, value]): [string, string][] => {
    const path = prefix ? `${prefix}.${key}` : key
    if (typeof value === 'string') {
      return [[path, value]]
    }
    return isRecord(value) ? leafPaths(value, path) : []
  })
}

function tree(entries: [string, string][]): Record<string, unknown> {
  const root: Record<string, unknown> = {}
  for (const [path, value] of entries) {
    const keys = path.split('.')
    let node = root
    for (const key of keys.slice(0, -1)) {
      const child = node[key]
      if (isRecord(child)) {
        node = child
      } else {
        const created: Record<string, unknown> = {}
        node[key] = created
        node = created
      }
    }
    node[keys.at(-1)!] = value
  }
  return root
}

const ENGLISH_LEAVES = leafPaths(
  mergeLocaleOverlay(
    JSON.parse(readFileSync(ENGLISH_PATH, 'utf8')),
    JSON.parse(readFileSync(QUIBO_ENGLISH_PATH, 'utf8'))
  )
)
const ELIGIBLE = ENGLISH_LEAVES.filter(
  ([path, value]) => value.length > 0 && !isProtectedPluginTranslationPath(path)
)

async function packPlugin(entries: [string, string][]): Promise<ValidDiscoveredPlugin> {
  const rootDir = await mkdtemp(join(tmpdir(), 'orca-english-source-'))
  roots.push(rootDir)
  await mkdir(join(rootDir, 'locales'))
  await writeFile(
    join(rootDir, 'locales', 'pt-BR.json'),
    JSON.stringify(tree(entries.map(([path, value]) => [path, `[pt] ${value}`])))
  )
  return {
    pluginKey: 'samples.pack',
    rootDir,
    manifest: pluginManifestSchema.parse({
      manifestVersion: 1,
      id: 'pack',
      publisher: 'samples',
      name: 'Pack',
      version: '1.0.0',
      engines: { orca: '>=1.0.0' },
      pluginApi: 1,
      capabilities: [],
      contributes: { languagePacks: [{ locale: 'pt-BR', path: 'locales/pt-BR.json' }] }
    }),
    consentFingerprint: 'fingerprint',
    contentHash: null,
    isDev: false
  }
}

async function reconcileWith(texts: (string | null)[], plugin: ValidDiscoveredPlugin) {
  const { PluginLanguagePackRegistry } = await import('./plugin-language-pack-registry')
  const registry = new PluginLanguagePackRegistry(acceptingVerifier)
  english.texts = [...texts]
  await registry.reconcile([plugin], () => true)
  return registry
}

beforeEach(() => {
  vi.resetModules()
  english.texts = []
  english.paths = []
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

const allProtected = JSON.stringify(
  tree(ENGLISH_LEAVES.filter(([path]) => isProtectedPluginTranslationPath(path)))
)

it.each([
  ['an array root', '[]'],
  ['a string root that would enumerate as indexes', '"corrupt"'],
  ['a number root', '123'],
  ['a boolean root', 'true'],
  ['a null root', 'null'],
  ['an empty catalog', '{}'],
  ['an all-protected catalog', allProtected],
  [
    'an array beside a valid leaf',
    JSON.stringify({ csv: { loadingCell: 'Loading…' }, bad: [1, null] })
  ],
  ['a number beside a valid leaf', JSON.stringify({ csv: { loadingCell: 'Loading…' }, bad: 42 })],
  ['a nested null', JSON.stringify({ csv: { loadingCell: 'Loading…', n: null } })],
  ['a nested boolean', JSON.stringify({ csv: { loadingCell: 'Loading…', t: true } })]
])('publishes nothing and blames no plugin for %s', async (_label, text) => {
  const plugin = await packPlugin(ELIGIBLE.slice(0, 10))
  const registry = await reconcileWith([text], plugin)
  expect(registry.list()).toEqual([])
  expect(registry.error(plugin.pluginKey)).toBeNull()
})

it('measures coverage against every eligible English string, not the main-process subset', async () => {
  expect(english.paths).toEqual([])
  const full = await reconcileWith([], await packPlugin(ELIGIBLE))
  expect(full.list()[0]?.coverage).toBe(100)
  expect(english.paths).toEqual([ENGLISH_PATH])
  expect(existsSync(english.paths[0])).toBe(true)

  vi.resetModules()
  const partial = await reconcileWith([], await packPlugin(ELIGIBLE.slice(0, 1000)))
  expect(partial.list()[0]?.coverage).toBe(Math.floor((1000 / ELIGIBLE.length) * 100))
})

it('retries an invalid English source and then caches the valid one', async () => {
  const { PluginLanguagePackRegistry } = await import('./plugin-language-pack-registry')
  const registry = new PluginLanguagePackRegistry(acceptingVerifier)
  const plugin = await packPlugin(ELIGIBLE.slice(0, 10))
  english.texts = ['"corrupt"']
  const reads = async () => {
    await registry.reconcile([plugin], () => true)
    return [english.paths.length, registry.list().length]
  }
  expect(await reads()).toEqual([1, 0])
  expect(await reads()).toEqual([2, 1])
  expect(await reads()).toEqual([2, 1])
})
