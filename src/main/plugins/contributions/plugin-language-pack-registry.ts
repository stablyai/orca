import type { PluginLanguagePackRegistration } from '../../../shared/plugins/artifacts/plugin-language-pack-artifact'
import type { EnglishSourceLookup } from '../../../shared/plugins/languages/plugin-translation-string-policy'
import type { PluginManifest } from '../../../shared/plugins/manifest/plugin-manifest'
import { PLUGIN_LANGUAGE_PACK_MAX_BYTES } from '../artifacts/plugin-artifact-validation'
import { readContainedPluginArtifactText } from '../artifacts/plugin-contained-artifact'
import { PluginArtifactPackRegistry } from './plugin-artifact-pack-registry'
import type { PluginContentVerifier } from '../artifacts/plugin-content-integrity'

type LanguagePackContribution = PluginManifest['contributes']['languagePacks'][number]

type EnglishSource = { translatablePaths: ReadonlySet<string>; lookup: EnglishSourceLookup }
type EnglishCatalogEntry = readonly [path: string, value: string]

let englishSource: Promise<EnglishSource> | null = null

const PLURAL_SUFFIX_RE = /_(?:zero|one|two|few|many|other)$/

// Why lazy: only users who load a language pack need the precomputed English baseline.
function loadEnglishSource(): Promise<EnglishSource> {
  if (!englishSource) {
    const pending = Promise.all([
      import('../../../renderer/src/i18n/locales/en.json?entries'),
      import('../../../shared/plugins/artifacts/plugin-language-pack-artifact')
    ]).then(([catalog, { isProtectedPluginTranslationPath }]) => {
      const translatablePaths = new Set<string>()
      const lookup = new Map<string, string>()
      for (const [path, value] of catalog.default as EnglishCatalogEntry[]) {
        lookup.set(path, value)
        if (value.length > 0 && !isProtectedPluginTranslationPath(path)) {
          translatablePaths.add(path)
        }
      }
      return {
        translatablePaths,
        lookup: (path: string) => {
          const exact = lookup.get(path)
          if (exact !== undefined) {
            return exact
          }
          const base = path.replace(PLURAL_SUFFIX_RE, '')
          return base === path ? undefined : (lookup.get(`${base}_other`) ?? lookup.get(base))
        }
      }
    })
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
