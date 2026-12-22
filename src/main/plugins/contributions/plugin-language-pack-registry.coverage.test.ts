// @orca-isolated-worker
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createMainLocaleSubsetPlugin } from '../../../../config/build-plugins/main-locale-subset'
import { parsePluginLanguagePackArtifact } from '../../../shared/plugins/artifacts/plugin-language-pack-artifact'
import {
  isUsablePluginLanguagePack,
  translatableCatalogPaths
} from '../../../shared/plugins/languages/plugin-language-pack-coverage'
import { englishSourceLookup } from '../../../shared/plugins/languages/plugin-translation-string-policy'
import { mergeLocaleOverlay } from '../../../shared/quibo/locale-overlay'
import { pluginManifestSchema } from '../../../shared/plugins/manifest/plugin-manifest'
import { PluginContentVerifier } from '../artifacts/plugin-content-integrity'
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'
import { PluginLanguagePackRegistry } from './plugin-language-pack-registry'

const ENGLISH_PATH = resolve('src/renderer/src/i18n/locales/en.json')
const QUIBO_ENGLISH_PATH = resolve('src/renderer/src/i18n/quibo/en.json')
const LOADING_CELL = 'csv.loadingCell'
const MULTILINE = 'auto.components.settings.TerminalPane.f58cb71f53'

const full = mergeLocaleOverlay(
  JSON.parse(readFileSync(ENGLISH_PATH, 'utf8')),
  JSON.parse(readFileSync(QUIBO_ENGLISH_PATH, 'utf8'))
)
const fullLookup = englishSourceLookup(full)
const fullPaths = [...translatableCatalogPaths(full)].sort()
let subset: Record<string, unknown>
let mainPaths: Set<string>
let rootDir: string

class AcceptingVerifier extends PluginContentVerifier {
  override async verify(): Promise<void> {}
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The slice of Rolldown's plugin context the locale subset hooks read here. */
type SubsetHookContext = { meta?: { watchMode: boolean } }
type SubsetHook = (this: SubsetHookContext, ...args: unknown[]) => unknown

function isSubsetHook(hook: unknown): hook is SubsetHook {
  return typeof hook === 'function'
}

/** The subset plugin declares each hook as a plain function, so tests call it with a fixture context. */
function callHook(hook: unknown, context: SubsetHookContext, ...args: unknown[]): unknown {
  if (!isSubsetHook(hook)) {
    throw new Error('plugin hook is not a function')
  }
  return hook.call(context, ...args)
}

beforeAll(async () => {
  // The non-watch main build prunes plain locale imports to what main source names.
  const plugin = createMainLocaleSubsetPlugin()
  await callHook(plugin.buildStart, { meta: { watchMode: false } })
  const [orca, quibo] = await Promise.all(
    [ENGLISH_PATH, QUIBO_ENGLISH_PATH].map(async (file) =>
      JSON.parse(String(await callHook(plugin.load, {}, file)))
    )
  )
  subset = mergeLocaleOverlay(orca, quibo)
  mainPaths = translatableCatalogPaths(subset)
  rootDir = await mkdtemp(join(tmpdir(), 'orca-language-coverage-'))
  await mkdir(join(rootDir, 'locales'))
})

afterAll(async () => {
  await rm(rootDir, { recursive: true, force: true })
})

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

function translated(paths: string[]): [string, string][] {
  return paths.map((path) => [path, `[pt] ${fullLookup(path)}`])
}

async function loadPack(locale: string, entries: [string, string][]) {
  await writeFile(join(rootDir, 'locales', `${locale}.json`), JSON.stringify(tree(entries)))
  const plugin: ValidDiscoveredPlugin = {
    pluginKey: `samples.${locale.toLowerCase()}`,
    rootDir,
    manifest: pluginManifestSchema.parse({
      manifestVersion: 1,
      id: locale.toLowerCase(),
      publisher: 'samples',
      name: locale,
      version: '1.0.0',
      engines: { orca: '>=1.0.0' },
      pluginApi: 1,
      capabilities: [],
      contributes: { languagePacks: [{ locale, path: `locales/${locale}.json` }] }
    }),
    consentFingerprint: 'fingerprint',
    contentHash: null,
    isDev: false
  }
  const registry = new PluginLanguagePackRegistry(new AcceptingVerifier())
  await registry.reconcile([plugin], () => true)
  const [pack] = registry.list()
  expect(pack).toBeDefined()
  return pack
}

it('scores a main-only pack as unusable and a renderer-heavy pack as usable', async () => {
  const mainOnly = fullPaths.filter((path) => mainPaths.has(path))
  const rendererOnly = fullPaths.filter((path) => !mainPaths.has(path))
  expect(mainOnly.length).toBeGreaterThan(0)
  expect(mainOnly.length / fullPaths.length).toBeLessThan(0.1)

  const mainPack = await loadPack('pt-BR', translated(mainOnly))
  expect(mainPack.coverage).toBe(Math.floor((mainOnly.length / fullPaths.length) * 100))
  expect(isUsablePluginLanguagePack(mainPack)).toBe(false)

  const rendererPack = await loadPack('es', translated(rendererOnly))
  expect(rendererPack.coverage).toBe(Math.floor((rendererOnly.length / fullPaths.length) * 100))
  expect(isUsablePluginLanguagePack(rendererPack)).toBe(true)
})

it('applies length and newline policy with the full English source only', async () => {
  expect(mainPaths.has(LOADING_CELL)).toBe(false)
  expect(mainPaths.has(MULTILINE)).toBe(false)
  expect(fullLookup(MULTILINE)).toContain('\n')
  const control = fullPaths.find(
    (path) =>
      !mainPaths.has(path) &&
      path !== LOADING_CELL &&
      path !== MULTILINE &&
      !fullLookup(path)!.includes('\n')
  )!
  const entries: [string, string][] = [
    [LOADING_CELL, 'C'.repeat(65)],
    [MULTILINE, '--rcfile\n/ruta/a/rcfile'],
    [control, `${fullLookup(control)}\nextra`]
  ]

  const { catalog } = await loadPack('fr', entries)
  const kept = translatableCatalogPaths(catalog)
  expect([kept.has(LOADING_CELL), kept.has(MULTILINE), kept.has(control)]).toEqual([
    false,
    true,
    false
  ])

  const subsetParse = parsePluginLanguagePackArtifact(
    JSON.stringify(tree(entries)),
    'tolerant',
    englishSourceLookup(subset)
  )
  if (!subsetParse.ok) {
    throw new Error(subsetParse.error)
  }
  const keptWithSubset = translatableCatalogPaths(subsetParse.catalog)
  expect([
    keptWithSubset.has(LOADING_CELL),
    keptWithSubset.has(MULTILINE),
    keptWithSubset.has(control)
  ]).toEqual([true, false, false])
})
