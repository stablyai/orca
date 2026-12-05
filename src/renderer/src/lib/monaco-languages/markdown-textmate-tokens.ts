import type * as Monaco from 'monaco-editor'
import type { LanguageRegistration } from 'shiki/core'
import type { IToken } from 'shiki/textmate'
import type { BundledLanguageInfo } from 'shiki/types'
import {
  MARKDOWN_THEMABLE_SCOPES,
  MARKDOWN_TOKEN_PREFIX
} from '../editor/appearance/plugin-monaco-token-rules'
import { customHighlightLanguage } from '../syntax-highlighting/custom-highlight-languages'
import { COLD_GRAMMAR_LINE_ATTEMPTS } from '../syntax-highlighting/textmate-core'
import { ARKTS_MARKDOWN_FENCE_GRAMMAR, UNKNOWN_FENCE_LANGUAGE_SCOPE } from './arkts-markdown-fence'
import { loadBuiltInMarkdownRules, matchesPrefix } from './markdown-monaco-theme-rules'
import { createTokensProvider, loadEditorCore } from './textmate-token-provider'

type MonacoModule = {
  editor: Pick<typeof Monaco.editor, 'defineTheme'>
  languages: Pick<typeof Monaco.languages, 'setTokensProvider'>
}

const MARKDOWN_LANGUAGE_ID = 'markdown'
const MARKDOWN_SCOPE_NAME = 'text.html.markdown'
// The catch-all fence rule captures the whole info string, e.g. `ts title="a.ts"`.
const FENCE_INFO_SEPARATOR = /[\s{,:?]/

/** Monaco takes one scope per token, so pick the innermost one a theme rule styles, as VS Code's cascade would. */
function createScopeMapper(selectors: ReadonlySet<string>): (scopes: readonly string[]) => string {
  return (scopes) => {
    for (let index = scopes.length - 1; index >= 0; index -= 1) {
      if (matchesPrefix(selectors, scopes[index])) {
        return `${MARKDOWN_TOKEN_PREFIX}${scopes[index]}`
      }
    }
    return MARKDOWN_TOKEN_PREFIX + MARKDOWN_SCOPE_NAME
  }
}

type FenceLanguage = {
  id: string
  load: () => Promise<readonly LanguageRegistration[]>
}

function fenceLanguagesByLabel(
  bundledLanguagesInfo: readonly BundledLanguageInfo[],
  embeddedLanguageIds: readonly string[]
): Map<string, FenceLanguage> {
  const embedded = new Set(embeddedLanguageIds)
  const byLabel = new Map<string, FenceLanguage>()
  for (const info of bundledLanguagesInfo) {
    if (embedded.has(info.id)) {
      const fence = { id: info.id, load: async () => (await info.import()).default }
      for (const label of [info.id, ...(info.aliases ?? [])]) {
        byLabel.set(label, fence)
      }
    }
  }
  return byLabel
}

/** VS Code's markdown grammar with Dark+/Light+ colors; YAML loads up front for frontmatter, fence grammars on first sight. */
export async function createMarkdownTokensProvider(
  monaco: MonacoModule
): Promise<Monaco.languages.TokensProvider> {
  const [
    editorCore,
    { default: markdownGrammars },
    { default: yamlGrammars },
    { bundledLanguagesInfo },
    { rules: darkRules },
    { rules: lightRules }
  ] = await Promise.all([
    loadEditorCore(),
    import('shiki/langs/markdown.mjs'),
    import('shiki/langs/yaml.mjs'),
    import('shiki/langs'),
    loadBuiltInMarkdownRules('dark'),
    loadBuiltInMarkdownRules('light')
  ])
  // Why: frontmatter embeds YAML at the document start, with no fence label to trigger a lazy load.
  await editorCore.core.loadLanguage(...markdownGrammars, ...yamlGrammars)

  // Why: Orca's editors all use the built-in theme names; redefining them keeps every setTheme caller unchanged.
  monaco.editor.defineTheme('vs-dark', {
    base: 'vs-dark',
    inherit: true,
    rules: darkRules,
    colors: {}
  })
  monaco.editor.defineTheme('vs', { base: 'vs', inherit: true, rules: lightRules, colors: {} })
  const mapScopes = createScopeMapper(
    new Set([
      ...[...darkRules, ...lightRules].map((rule) =>
        rule.token.slice(MARKDOWN_TOKEN_PREFIX.length)
      ),
      ...MARKDOWN_THEMABLE_SCOPES
    ])
  )

  const fenceLanguages = fenceLanguagesByLabel(
    bundledLanguagesInfo,
    markdownGrammars[0]?.embeddedLangsLazy ?? []
  )
  const arktsFence = customHighlightLanguage('ets')
  if (arktsFence) {
    const fence = {
      id: arktsFence.id,
      // Why: the injection grammar is what teaches markdown the ets fence once its grammar exists.
      load: async () => [...(await arktsFence.load()), ARKTS_MARKDOWN_FENCE_GRAMMAR]
    }
    for (const label of ['ets', 'arkts']) {
      fenceLanguages.set(label, fence)
    }
  }
  const requestedFenceLanguages = new Set<string>()
  let refreshQueued = false

  function refreshProvider(): void {
    if (refreshQueued) {
      return
    }
    refreshQueued = true
    queueMicrotask(() => {
      refreshQueued = false
      // Why: loading a grammar rebuilds markdown's grammar; replacing the provider retokenizes from its fresh start state.
      monaco.languages.setTokensProvider(MARKDOWN_LANGUAGE_ID, buildProvider())
    })
  }

  function loadFenceLanguage(label: string): void {
    const info = fenceLanguages.get(label.trim().split(FENCE_INFO_SEPARATOR)[0].toLowerCase())
    if (!info || requestedFenceLanguages.has(info.id)) {
      return
    }
    requestedFenceLanguages.add(info.id)
    void info
      .load()
      .then((grammars) => editorCore.core.loadLanguage(...grammars))
      .then(refreshProvider)
      .catch((error: unknown) => {
        console.warn(
          `[markdown] failed to load the ${info.id} fence grammar; it stays plain`,
          error
        )
      })
  }

  function observeFenceLabels(line: string, tokens: readonly IToken[]): void {
    for (const token of tokens) {
      if (token.scopes.at(-1) === UNKNOWN_FENCE_LANGUAGE_SCOPE) {
        loadFenceLanguage(line.slice(token.startIndex, token.endIndex))
      }
    }
  }

  function buildProvider(): Monaco.languages.TokensProvider {
    return createTokensProvider(
      editorCore,
      editorCore.core.getLanguage(MARKDOWN_LANGUAGE_ID),
      MARKDOWN_SCOPE_NAME,
      mapScopes,
      observeFenceLabels,
      // Why: each fence grammar compiles on its first block, long after the markdown root has warmed.
      COLD_GRAMMAR_LINE_ATTEMPTS
    )
  }

  return buildProvider()
}
