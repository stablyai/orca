import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { withoutByteOrderMark } from '#shared/text/byte-order-mark'
import { PLUGIN_MANIFEST_FILENAME } from '#shared/plugins/manifest/plugin-manifest'
import type { PluginLockEntry } from '#shared/plugins/installation/plugin-install-lockfile'
import {
  isOfficialMarketplaceGitSource,
  isOfficialOrganizationGitSource
} from '#shared/plugins/catalog/plugin-marketplace'
import { readFile } from 'node:fs/promises'
import { setImmediate as yieldToEvents } from 'node:timers/promises'
import type { PluginLanguagePackRegistration } from '#shared/plugins/artifacts/plugin-language-pack-artifact'
import type { EnglishSourceLookup } from '#shared/plugins/languages/plugin-translation-string-policy'
import type { PluginManifest } from '#shared/plugins/manifest/plugin-manifest'
import { isCatalogObject } from '#shared/i18n/i18n-catalog-object'
import { PLUGIN_LANGUAGE_PACK_MAX_BYTES } from '../artifacts/plugin-artifact-validation'
import {
  resolveContainedPluginArtifact,
  readBoundedFileBytes
} from '../artifacts/plugin-contained-artifact'
import { PluginArtifactPackRegistry } from './plugin-artifact-pack-registry'
import type { PluginContentVerifier } from '../artifacts/plugin-content-integrity'
import {
  isInvalidDiscoveredPlugin,
  type DiscoveredPlugin,
  type ValidDiscoveredPlugin
} from '../discovery/plugin-discovery'
import { memoizeSuccessfulLoad } from '#shared/concurrency/memoize-successful-load'

type LanguagePackContribution = PluginManifest['contributes']['languagePacks'][number]

type EnglishSource = { translatablePaths: ReadonlySet<string>; lookup: EnglishSourceLookup }

type EnglishSourceOutcome = { ok: true; source: EnglishSource } | { ok: false }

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

declare const __ORCA_ORCAD_STANDALONE__: boolean | undefined

async function buildEnglishSource(): Promise<EnglishSource> {
  if (typeof __ORCA_ORCAD_STANDALONE__ === 'boolean' && __ORCA_ORCAD_STANDALONE__) {
    throw new Error('Standalone orcad does not ship the English catalog')
  }
  // Why ?asset: main builds subset plain locale imports, so coverage and policy need the shipped full file.
  const [{ default: englishCatalogPath }, { translatableCatalogPaths }, { englishSourceLookup }] =
    await Promise.all([
      import('../../../renderer/src/i18n/locales/en.json?asset'),
      import('#shared/plugins/languages/plugin-language-pack-coverage'),
      import('#shared/plugins/languages/plugin-translation-string-policy')
    ])
  let english: unknown = parseEnglishCatalog(await readFile(englishCatalogPath, 'utf8'))
  await yieldToEvents()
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
const loadEnglishSource = memoizeSuccessfulLoad(buildEnglishSource)

export class PluginLanguagePackRegistry extends PluginArtifactPackRegistry<
  LanguagePackContribution,
  PluginLanguagePackRegistration
> {
  private outcome: Promise<EnglishSourceOutcome> | null = null
  private outerOwned = false
  private source: EnglishSource | null = null

  private readonly provenance = new Map<ValidDiscoveredPlugin, Promise<PluginLockEntry | null>>()

  constructor(
    contentVerifier: PluginContentVerifier,
    private readonly currentProvenance?: (key: string) => Promise<PluginLockEntry | null>
  ) {
    super({
      contentVerifier,
      contributions: (plugin) => plugin.manifest.contributes.languagePacks,
      load: async (plugin, contribution, evidence) => {
        const english = this.source
        const artifact = await resolveContainedPluginArtifact(
          plugin.rootDir,
          contribution.path,
          PLUGIN_LANGUAGE_PACK_MAX_BYTES
        )
        const bytes = await readBoundedFileBytes(artifact, PLUGIN_LANGUAGE_PACK_MAX_BYTES)
        const text = withoutByteOrderMark(bytes.toString('utf8'))
        const path = contribution.path.replaceAll('\\', '/')
        let official = false
        if (
          !plugin.isDev &&
          plugin.contentHash !== null &&
          evidence &&
          plugin.manifestDigest &&
          evidence.get(PLUGIN_MANIFEST_FILENAME) === plugin.manifestDigest &&
          evidence.has(path) &&
          artifact === resolve(plugin.rootDir, ...path.split('/'))
        ) {
          const entry = await this.provenance.get(plugin)
          const trusted =
            entry?.source.kind === 'bundled' ||
            (entry?.source.kind === 'marketplace' &&
              isOfficialMarketplaceGitSource(entry.source.marketplace.url) &&
              isOfficialOrganizationGitSource(entry.source.plugin.url))
          official = Boolean(
            trusted &&
            entry?.pluginKey === plugin.pluginKey &&
            entry.contentHash === plugin.contentHash &&
            entry.version === plugin.manifest.version &&
            evidence.get(path) === createHash('sha256').update(bytes).digest('hex')
          )
        }
        const [
          { parsePluginLanguagePackArtifact, pluginLanguageResourceId },
          { pluginLanguagePackCoverage }
        ] = await Promise.all([
          import('#shared/plugins/artifacts/plugin-language-pack-artifact'),
          import('#shared/plugins/languages/plugin-language-pack-coverage')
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
          ...(official ? { official: true } : {}),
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
      for (const plugin of discovered) {
        if (
          !isInvalidDiscoveredPlugin(plugin) &&
          isApproved(plugin) &&
          !plugin.isDev &&
          plugin.contentHash !== null &&
          plugin.manifest.contributes.languagePacks.length > 0
        ) {
          this.provenance.set(
            plugin,
            this.currentProvenance?.(plugin.pluginKey).catch(() => null) ?? Promise.resolve(null)
          )
        }
      }
      await super.reconcile(discovered, isApproved)
    } finally {
      await Promise.all(this.provenance.values())
      this.provenance.clear()
      this.source = null
      if (!this.outerOwned) {
        this.outcome = null
      }
    }
  }
}
