import { readFile } from 'node:fs/promises'
import { setImmediate as yieldToEvents } from 'node:timers/promises'
import type { PluginLanguagePackRegistration } from '../../../shared/plugins/artifacts/plugin-language-pack-artifact'
import type { EnglishSourceLookup } from '../../../shared/plugins/languages/plugin-translation-string-policy'
import type { PluginManifest } from '../../../shared/plugins/manifest/plugin-manifest'
import { isCatalogObject } from '../../../shared/i18n/i18n-catalog-object'
import { mergeLocaleOverlay } from '../../../shared/quibo/locale-overlay'
import { PLUGIN_LANGUAGE_PACK_MAX_BYTES } from '../artifacts/plugin-artifact-validation'
import { readContainedPluginArtifactText } from '../artifacts/plugin-contained-artifact'
import { PluginArtifactPackRegistry } from './plugin-artifact-pack-registry'
import type { PluginContentVerifier } from '../artifacts/plugin-content-integrity'
import type { DiscoveredPlugin, ValidDiscoveredPlugin } from '../discovery/plugin-discovery'

type LanguagePackContribution = PluginManifest['contributes']['languagePacks'][number]

type EnglishSource = { translatablePaths: ReadonlySet<string>; lookup: EnglishSourceLookup }

type EnglishSourceOutcome = { ok: true; source: EnglishSource } | { ok: false }

let englishSource: Promise<EnglishSource> | null = null

// Why a helper: the decoded catalog string becomes unreachable before any walk allocates.
function parseEnglishCatalog(raw: string): unknown {
  return JSON.parse(raw)
}

/** Every branch a plain object and every leaf a string; anything else means a corrupt host catalog. */
function assertValidEnglishCatalogTree(root: unknown): asserts root is Record<string, unknown> {
  if (!isCatalogObject(root)) {
    throw new Error('English catalog root is not a JSON object')
  }
  const pending: Record<string, unknown>[] = [root]
  while (pending.length > 0) {
    const node = pending.pop()!
    for (const key of Object.keys(node)) {
      const value = node[key]
      if (typeof value === 'string') {
        continue
      }
      if (!isCatalogObject(value)) {
        throw new Error(`English catalog value at key "${key}" is not a string or object`)
      }
      pending.push(value)
    }
  }
}

async function buildEnglishSource(): Promise<EnglishSource> {
  // Why ?asset: main builds subset plain locale imports, so coverage and policy need the shipped full file.
  const [
    { default: englishCatalogPath },
    { default: quiboEnglish },
    { translatableCatalogPaths },
    { englishSourceLookup }
  ] = await Promise.all([
    import('../../../renderer/src/i18n/locales/en.json?asset'),
    import('../../../renderer/src/i18n/quibo/en.json?raw'),
    import('../../../shared/plugins/languages/plugin-language-pack-coverage'),
    import('../../../shared/plugins/languages/plugin-translation-string-policy')
  ])
  let english: unknown = parseEnglishCatalog(await readFile(englishCatalogPath, 'utf8'))
  await yieldToEvents()
  assertValidEnglishCatalogTree(english)
  // The overlay would hide an empty upstream catalog, so check that alone first.
  if (translatableCatalogPaths(english).size === 0) {
    throw new Error('English catalog has no translatable strings')
  }
  english = mergeLocaleOverlay(english, JSON.parse(quiboEnglish))
  assertValidEnglishCatalogTree(english)
  const translatablePaths = translatableCatalogPaths(english)
  if (translatablePaths.size === 0) {
    throw new Error('English catalog has no translatable strings')
  }
  await yieldToEvents()
  const lookup = englishSourceLookup(english)
  english = null
  return { translatablePaths, lookup }
}

// Why lazy: the English catalog only matters once a language pack loads.
function loadEnglishSource(): Promise<EnglishSource> {
  if (!englishSource) {
    const pending = buildEnglishSource().catch((error: unknown) => {
      if (englishSource === pending) {
        englishSource = null
      }
      throw error
    })
    englishSource = pending
  }
  return englishSource
}

export class PluginLanguagePackRegistry extends PluginArtifactPackRegistry<
  LanguagePackContribution,
  PluginLanguagePackRegistration
> {
  private outcome: Promise<EnglishSourceOutcome> | null = null
  private outerOwned = false
  private source: EnglishSource | null = null

  constructor(contentVerifier: PluginContentVerifier) {
    super({
      contentVerifier,
      contributions: (plugin) => plugin.manifest.contributes.languagePacks,
      load: async (plugin, contribution) => {
        const english = this.source
        const text = await readContainedPluginArtifactText(
          plugin.rootDir,
          contribution.path,
          PLUGIN_LANGUAGE_PACK_MAX_BYTES
        )
        const [
          { parsePluginLanguagePackArtifact, pluginLanguageResourceId },
          { pluginLanguagePackCoverage }
        ] = await Promise.all([
          import('../../../shared/plugins/artifacts/plugin-language-pack-artifact'),
          import('../../../shared/plugins/languages/plugin-language-pack-coverage')
        ])
        const parsed = parsePluginLanguagePackArtifact(text, 'tolerant', english?.lookup)
        if (!parsed.ok) {
          throw new Error(`language pack "${contribution.locale}" ${parsed.error}`)
        }
        // Why null: without English, policy and coverage are unknown; a host fault must not blame the plugin.
        if (!english) {
          return null
        }
        const id = `plugin:${plugin.pluginKey}/${contribution.locale}` as const
        return {
          id,
          resourceLanguage: pluginLanguageResourceId(id),
          pluginKey: plugin.pluginKey,
          locale: contribution.locale,
          ...(contribution.displayName ? { displayName: contribution.displayName } : {}),
          catalog: parsed.catalog,
          coverage: pluginLanguagePackCoverage(parsed.catalog, english.translatablePaths)
        }
      }
    })
  }

  /** Shares one English source outcome across every pass until endReconcile. */
  beginReconcile(): void {
    this.outcome = null
    this.outerOwned = true
  }

  endReconcile(): void {
    this.outcome = null
    this.outerOwned = false
  }

  override async reconcile(
    discovered: readonly DiscoveredPlugin[],
    isApproved: (plugin: ValidDiscoveredPlugin) => boolean
  ): Promise<void> {
    try {
      if (this.hasCandidates(discovered, isApproved)) {
        this.outcome ??= loadEnglishSource().then(
          (source): EnglishSourceOutcome => ({ ok: true, source }),
          (error: unknown): EnglishSourceOutcome => {
            console.warn(
              '[plugins] language packs unavailable: English source could not be loaded',
              error
            )
            return { ok: false }
          }
        )
        const outcome = await this.outcome
        this.source = outcome.ok ? outcome.source : null
      } else {
        this.source = null
      }
      await super.reconcile(discovered, isApproved)
    } finally {
      this.source = null
      if (!this.outerOwned) {
        this.outcome = null
      }
    }
  }
}
