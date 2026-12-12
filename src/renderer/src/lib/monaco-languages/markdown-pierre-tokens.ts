import type * as Monaco from 'monaco-editor'
import { MARKDOWN_TOKEN_PREFIX } from '../editor/appearance/plugin-monaco-token-rules'
import {
  PIERRE_TOKEN_TO_MARKDOWN_SCOPE,
  loadBuiltInMarkdownRules
} from './markdown-monaco-theme-rules'
import { createPierreTokensProvider } from './pierre-token-provider'

type MonacoModule = {
  editor: Pick<typeof Monaco.editor, 'defineTheme'>
}

const MARKDOWN_FALLBACK_SCOPE = `${MARKDOWN_TOKEN_PREFIX}text.html.markdown`

export function mapMarkdownTokenName(tokenName: string): string {
  const scope = PIERRE_TOKEN_TO_MARKDOWN_SCOPE.get(tokenName)
  return scope ? `${MARKDOWN_TOKEN_PREFIX}${scope}` : MARKDOWN_FALLBACK_SCOPE
}

/** @pierre/highlights markdown tokenizer with Dark+/Light+ colors, YAML frontmatter, and built-in fenced code blocks. */
export async function createMarkdownTokensProvider(
  monaco: MonacoModule
): Promise<Monaco.languages.TokensProvider> {
  const [provider, { rules: darkRules }, { rules: lightRules }] = await Promise.all([
    createPierreTokensProvider('markdown', mapMarkdownTokenName),
    loadBuiltInMarkdownRules('dark'),
    loadBuiltInMarkdownRules('light')
  ])

  // Why: Orca's editors all use the built-in theme names; redefining them keeps every setTheme caller unchanged.
  monaco.editor.defineTheme('vs-dark', {
    base: 'vs-dark',
    inherit: true,
    rules: darkRules,
    colors: {}
  })
  monaco.editor.defineTheme('vs', { base: 'vs', inherit: true, rules: lightRules, colors: {} })

  return provider
}
