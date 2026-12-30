import {
  isPluginSyntaxMetadata,
  type PluginSyntaxMetadata
} from '../../../../../shared/plugins/artifacts/plugin-syntax-artifact'
import { createPluginContentListStore } from '../catalog/plugin-content-list-store'
import { prunePluginSyntaxFailures } from './plugin-syntax-failures'
import {
  matchPluginFile,
  pluginFileMatchRank
} from '../../../../../shared/plugins/contributions/plugin-file-match'

const syntaxes = createPluginContentListStore<PluginSyntaxMetadata>({
  kind: 'syntaxes',
  list: (api) => api.listSyntaxes,
  isEntry: isPluginSyntaxMetadata
})

export const usePluginSyntaxStore = syntaxes.useStore

// Why: an updated or removed plugin must not keep a failure for a revision that is gone.
usePluginSyntaxStore.subscribe((state) => {
  if (state.loaded) {
    prunePluginSyntaxFailures(state.entries)
  }
})
export const usePluginSyntaxes = syntaxes.useEntries
export const ensurePluginSyntaxesLoaded = syntaxes.ensureLoaded

/** The plugin syntax for a fenced code block language tag: contribution id, then extension, then label. */
export function matchPluginSyntaxByLanguage(
  entries: readonly PluginSyntaxMetadata[],
  language: string
): PluginSyntaxMetadata | null {
  const key = language.trim().toLowerCase()
  if (!key) {
    return null
  }
  const extension = `.${key}`
  let best: PluginSyntaxMetadata | null = null
  let bestRank = 0
  for (const entry of entries) {
    const slash = entry.id.lastIndexOf('/')
    const syntaxId = slash === -1 ? '' : entry.id.slice(slash + 1).toLowerCase()
    const rank =
      syntaxId === key
        ? 3
        : entry.extensions.includes(extension)
          ? 2
          : entry.label.toLowerCase() === key
            ? 1
            : 0
    if (rank > bestRank || (rank > 0 && rank === bestRank && best && entry.id < best.id)) {
      best = entry
      bestRank = rank
    }
  }
  return best
}

/** The plugin syntax for a file: an exact file name wins, then the longest extension, then the lower id. */
export function matchPluginSyntax(
  entries: readonly PluginSyntaxMetadata[],
  filePath: string,
  mode: 'language' | 'overlay' = 'language'
): PluginSyntaxMetadata | null {
  let best: PluginSyntaxMetadata | null = null
  let bestRank = 0
  for (const entry of entries) {
    const match = matchPluginFile(
      filePath,
      mode === 'overlay' ? { extensions: entry.extensions, filenames: [] } : entry
    )
    if (mode === 'overlay' && (match?.by !== 'extension' || !match.extension.includes('.', 1))) {
      continue
    }
    const rank = pluginFileMatchRank(match)
    // Why: plugin load order is not stable across restarts, so ties need a fixed winner.
    if (rank > bestRank || (rank > 0 && rank === bestRank && best && entry.id < best.id)) {
      best = entry
      bestRank = rank
    }
  }
  return best
}

// Core languages whose Monaco id drives more than coloring: language services or Markdown features.
export const PLUGIN_PROTECTED_CORE_LANGUAGES: ReadonlySet<string> = new Set([
  'typescript',
  'javascript',
  'json',
  'css',
  'scss',
  'less',
  'html',
  'markdown'
])
// Orca maps these to a protected language only as a stopgap (JSP shown as HTML).
const PLUGIN_OVERRIDABLE_STOPGAP_EXTENSIONS = ['.jsp', '.jspf']

/** Whether a plugin syntax that claims this file may replace Orca's own language for it. */
export function canPluginSyntaxReplaceCoreLanguage(
  filePath: string,
  coreLanguage: string
): boolean {
  if (!PLUGIN_PROTECTED_CORE_LANGUAGES.has(coreLanguage)) {
    return true
  }
  const lowerPath = filePath.toLowerCase()
  return PLUGIN_OVERRIDABLE_STOPGAP_EXTENSIONS.some((extension) => lowerPath.endsWith(extension))
}

/** The plugin syntax that should color a file, or null to keep Orca's language. */
export function resolvePluginSyntaxForFile(
  entries: readonly PluginSyntaxMetadata[],
  filePath: string,
  coreLanguage: string
): PluginSyntaxMetadata | null {
  return canPluginSyntaxReplaceCoreLanguage(filePath, coreLanguage)
    ? matchPluginSyntax(entries, filePath)
    : null
}
