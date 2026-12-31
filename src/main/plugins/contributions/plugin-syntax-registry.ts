import { createHash } from 'node:crypto'
import type { PluginSyntaxContribution } from '#shared/plugins/contributions/plugin-content-pack-contributions'
import type {
  PluginGrammarArtifact,
  PluginLanguageConfiguration,
  PluginSyntaxMetadata,
  PluginSyntaxNavigationPayload,
  PluginSyntaxPayload
} from '#shared/plugins/artifacts/plugin-syntax-artifact'
import { errorMessage } from '#shared/errors/error-message'
import { readContainedPluginArtifactText } from '../artifacts/plugin-contained-artifact'
import {
  readPluginSyntaxNavigation,
  type PluginSyntaxNavigationFiles
} from '../artifacts/plugin-syntax-navigation-files'
import { PluginArtifactPackRegistry } from './plugin-artifact-pack-registry'
import type { PluginContentVerifier } from '../artifacts/plugin-content-integrity'
import type { DiscoveredPlugin, ValidDiscoveredPlugin } from '../discovery/plugin-discovery'

type SyntaxEntry = PluginSyntaxMetadata & {
  scopeName: string
  grammar: PluginGrammarArtifact
  configuration: PluginLanguageConfiguration
  /** Re-read and re-checked on each use, so idle parsers hold no memory. */
  readNavigation: (() => Promise<PluginSyntaxNavigationFiles>) | null
  navigationHash: string | null
}

function hashNavigation({ grammar, definitions }: PluginSyntaxNavigationFiles): string {
  return createHash('sha256').update(grammar).update('\0').update(definitions).digest('hex')
}

async function loadSyntax(
  plugin: ValidDiscoveredPlugin,
  contribution: PluginSyntaxContribution
): Promise<SyntaxEntry> {
  const {
    PLUGIN_SYNTAX_CONFIGURATION_MAX_BYTES,
    PLUGIN_SYNTAX_GRAMMAR_MAX_BYTES,
    parsePluginGrammarArtifact,
    parsePluginLanguageConfiguration
  } = await import('#shared/plugins/artifacts/plugin-syntax-artifact')
  const grammarText = await readContainedPluginArtifactText(
    plugin.rootDir,
    contribution.path,
    PLUGIN_SYNTAX_GRAMMAR_MAX_BYTES
  )
  const configurationText = contribution.configuration
    ? await readContainedPluginArtifactText(
        plugin.rootDir,
        contribution.configuration,
        PLUGIN_SYNTAX_CONFIGURATION_MAX_BYTES
      )
    : '{}'
  const { navigation } = contribution
  const readNavigation = navigation
    ? () => readPluginSyntaxNavigation(plugin.rootDir, navigation)
    : null
  try {
    const hash = createHash('sha256').update(grammarText).update('\0').update(configurationText)
    const navigationHash = readNavigation && hashNavigation(await readNavigation())
    if (navigationHash) {
      hash.update('\0').update(navigationHash)
    }
    return {
      id: `plugin:${plugin.pluginKey}/${contribution.id}`,
      pluginKey: plugin.pluginKey,
      label: contribution.title,
      extensions: contribution.extensions.map((extension) => extension.toLowerCase()),
      filenames: contribution.filenames.map((filename) => filename.toLowerCase()),
      // Why: open files re-tokenize when a plugin update changes the grammar they use.
      revision: hash.digest('hex').slice(0, 32),
      navigation: readNavigation !== null,
      readNavigation,
      navigationHash,
      scopeName: contribution.scopeName,
      grammar: parsePluginGrammarArtifact(grammarText, contribution.scopeName),
      configuration: parsePluginLanguageConfiguration(configurationText)
    }
  } catch (error) {
    throw new Error(`syntax "${contribution.id}": ${errorMessage(error)}`)
  }
}

/** Validates every syntax grammar when its plugin is approved, and hands one language's
 *  grammars to the renderer only when a matching file opens. */
export class PluginSyntaxRegistry {
  private readonly entries: PluginArtifactPackRegistry<PluginSyntaxContribution, SyntaxEntry>
  private readonly includeErrors = new Map<string, string>()
  private readonly pluginRevisions = new Map<string, string>()

  constructor(contentVerifier: PluginContentVerifier) {
    this.entries = new PluginArtifactPackRegistry({
      contentVerifier,
      contributions: (plugin) => plugin.manifest.contributes.syntaxes,
      load: loadSyntax
    })
  }

  private valid(): SyntaxEntry[] {
    return this.entries.list().filter((entry) => !this.includeErrors.has(entry.pluginKey))
  }

  list(): PluginSyntaxMetadata[] {
    return this.valid().map((entry) => {
      const { id, pluginKey, label, extensions, filenames, navigation } = entry
      const revision = this.revisionOf(entry)
      return { id, pluginKey, label, extensions, filenames, revision, navigation }
    })
  }

  private revisionOf({ pluginKey, revision }: SyntaxEntry): string {
    return this.pluginRevisions.get(pluginKey) ?? revision
  }

  error(pluginKey: string): string | null {
    return this.entries.error(pluginKey) ?? this.includeErrors.get(pluginKey) ?? null
  }

  async reconcile(
    discovered: readonly DiscoveredPlugin[],
    isApproved: (plugin: ValidDiscoveredPlugin) => boolean
  ): Promise<void> {
    await this.entries.reconcile(discovered, isApproved)
    // Why at approval: a broken include then shows on the plugin card, and opening a file never
    // pays for the check.
    this.includeErrors.clear()
    this.pluginRevisions.clear()
    const byPlugin = new Map<string, SyntaxEntry[]>()
    for (const entry of this.entries.list()) {
      const entries = byPlugin.get(entry.pluginKey) ?? []
      entries.push(entry)
      byPlugin.set(entry.pluginKey, entries)
    }
    if (byPlugin.size === 0) {
      return
    }
    const { validatePluginGrammarIncludes } =
      await import('#shared/plugins/artifacts/plugin-syntax-artifact')
    for (const [pluginKey, entries] of byPlugin) {
      try {
        validatePluginGrammarIncludes(entries.map((entry) => entry.grammar))
      } catch (error) {
        this.includeErrors.set(pluginKey, errorMessage(error))
        continue
      }
      if (entries.length > 1) {
        const hash = createHash('sha256')
        for (const entry of entries) {
          hash.update(entry.id).update('\0').update(entry.revision).update('\0')
        }
        this.pluginRevisions.set(pluginKey, hash.digest('hex').slice(0, 32))
      }
    }
  }

  async loadNavigation(id: string): Promise<PluginSyntaxNavigationPayload | null> {
    const entry = this.valid().find((candidate) => candidate.id === id)
    if (!entry?.readNavigation) {
      return null
    }
    const revision = this.revisionOf(entry)
    const files = await entry.readNavigation()
    if (hashNavigation(files) !== entry.navigationHash) {
      return null
    }
    const { grammar, definitions } = files
    return { revision, grammarBase64: grammar.toString('base64'), definitions }
  }

  load(id: string): PluginSyntaxPayload | null {
    const all = this.valid()
    const entry = all.find((candidate) => candidate.id === id)
    if (!entry) {
      return null
    }
    // Why the whole plugin: a grammar may include its sibling grammars' scopes.
    const grammars = all
      .filter((candidate) => candidate.pluginKey === entry.pluginKey)
      .map((candidate) => candidate.grammar)
    return {
      id: entry.id,
      revision: this.revisionOf(entry),
      scopeName: entry.scopeName,
      grammars: [entry.grammar, ...grammars.filter((grammar) => grammar !== entry.grammar)],
      configuration: entry.configuration
    }
  }
}
