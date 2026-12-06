import type { PluginLanguagePackRegistration } from '../../../shared/plugins/artifacts/plugin-language-pack-artifact'
import type { TranslatableCatalogPaths } from '../../../shared/plugins/languages/plugin-language-pack-coverage'
import type { EnglishSourceLookup } from '../../../shared/plugins/languages/plugin-translation-string-policy'
import type { PluginManifest } from '../../../shared/plugins/manifest/plugin-manifest'
import { PLUGIN_LANGUAGE_PACK_MAX_BYTES } from '../artifacts/plugin-artifact-validation'
import { readContainedPluginArtifactText } from '../artifacts/plugin-contained-artifact'
import { PluginArtifactPackRegistry } from './plugin-artifact-pack-registry'
import type { PluginContentVerifier } from '../artifacts/plugin-content-integrity'

type LanguagePackContribution = PluginManifest['contributes']['languagePacks'][number]

type EnglishSource = { translatablePaths: TranslatableCatalogPaths; lookup: EnglishSourceLookup }

let englishSource: Promise<EnglishSource> | null = null

// Read the build-time baseline only when a language pack loads.
function loadEnglishSource(): Promise<EnglishSource> {
  if (!englishSource) {
    const pending = Promise.all([
      import('./plugin-english-language-pack-baseline'),
      import('../../../shared/plugins/languages/plugin-language-pack-coverage'),
      import('../../../shared/plugins/languages/plugin-translation-string-policy')
    ])
      .then(
        async ([
          { default: loadBaseline },
          { englishBaselinePartition },
          { withEnglishPluralFallback }
        ]) => {
          const { partitions, translatableCount } = await loadBaseline()
          const readExact = (path: string) => {
            const entries = partitions[englishBaselinePartition(path)]
            return Object.hasOwn(entries, path) ? entries[path] : undefined
          }
          return {
            translatablePaths: {
              size: translatableCount,
              has: (path: string) => (readExact(path) ?? -1) >= 0
            },
            lookup: withEnglishPluralFallback((path) => {
              const facts = readExact(path)
              return facts === undefined || facts >= 0 ? facts : -facts - 1
            })
          }
        }
      )
      .catch((error: unknown) => {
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
  constructor(contentVerifier: PluginContentVerifier) {
    super({
      contentVerifier,
      contributions: (plugin) => plugin.manifest.contributes.languagePacks,
      load: async (plugin, contribution) => {
        const text = await readContainedPluginArtifactText(
          plugin.rootDir,
          contribution.path,
          PLUGIN_LANGUAGE_PACK_MAX_BYTES
        )
        const [
          english,
          { parsePluginLanguagePackArtifact, pluginLanguageResourceId },
          { pluginLanguagePackCoverage }
        ] = await Promise.all([
          loadEnglishSource(),
          import('../../../shared/plugins/artifacts/plugin-language-pack-artifact'),
          import('../../../shared/plugins/languages/plugin-language-pack-coverage')
        ])
        const parsed = parsePluginLanguagePackArtifact(text, 'tolerant', english.lookup)
        if (!parsed.ok) {
          throw new Error(`language pack "${contribution.locale}" ${parsed.error}`)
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
}
