import type * as Monaco from 'monaco-editor'
import { PIERRE_TOKEN_PREFIX } from '../editor/appearance/plugin-monaco-token-rules'
import { PIERRE_TOKEN_TO_SCOPE, ensurePierreThemes } from './markdown-monaco-theme-rules'
import { createPierreTokensProvider } from './pierre-token-provider'

type MonacoModule = {
  editor: Pick<typeof Monaco.editor, 'defineTheme'>
}

const MARKDOWN_FALLBACK_SCOPE = `${PIERRE_TOKEN_PREFIX}text.html.markdown`

export function mapMarkdownTokenName(tokenName: string): string {
  const scope = PIERRE_TOKEN_TO_SCOPE.get(tokenName)
  return scope ? `${PIERRE_TOKEN_PREFIX}${scope}` : MARKDOWN_FALLBACK_SCOPE
}

export async function createMarkdownTokensProvider(
  monaco: MonacoModule
): Promise<Monaco.languages.TokensProvider> {
  const [provider] = await Promise.all([
    createPierreTokensProvider('markdown', mapMarkdownTokenName),
    ensurePierreThemes(monaco)
  ])

  return provider
}
