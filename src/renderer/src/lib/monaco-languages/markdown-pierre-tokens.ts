import type * as Monaco from 'monaco-editor'
import type { LiveTokenizer } from '@pierre/highlights/core'
import { PIERRE_TOKEN_PREFIX } from '../editor/appearance/plugin-monaco-token-rules'
import { PIERRE_TOKEN_TO_SCOPE, ensurePierreThemes } from './markdown-monaco-theme-rules'
import {
  createPierreTokensProvider,
  createPierreTokensProviderFromRuntime,
  forEachPierreToken,
  type PierreRuntime
} from './pierre-token-provider'

type MonacoModule = {
  editor: Pick<typeof Monaco.editor, 'defineTheme'>
}

const MARKDOWN_FALLBACK_SCOPE = `${PIERRE_TOKEN_PREFIX}text.html.markdown`
const MARKDOWN_QUOTE_SCOPE = `${PIERRE_TOKEN_PREFIX}markup.quote`

export function mapMarkdownTokenName(tokenName: string): string {
  const scope = PIERRE_TOKEN_TO_SCOPE.get(tokenName)
  return scope ? `${PIERRE_TOKEN_PREFIX}${scope}` : MARKDOWN_FALLBACK_SCOPE
}

function isBlockquoteMarkerToken(
  line: string,
  startIndex: number,
  endIndex: number,
  name: string
): boolean {
  if (name !== 'punctuation.markup') {
    return false
  }
  for (let i = startIndex; i < endIndex; i++) {
    if (line.charCodeAt(i) === '>'.charCodeAt(0)) {
      return true
    }
  }
  return false
}

/**
 * Pierre captures only the `>` marker of a Markdown blockquote as `punctuation.markup` and leaves
 * unstyled quote prose as `none`. Promote those `none` runs after a blockquote marker to
 * `md.markup.quote` so themes style the full quote line while preserving inline formatting,
 * embedded code fences, and non-quote tables (`|` also uses `punctuation.markup`).
 */
export function readMarkdownLineTokens(
  tokenizer: LiveTokenizer,
  lineIndex: number,
  line: string,
  tokenNames: readonly string[]
): Monaco.languages.IToken[] {
  const tokens: Monaco.languages.IToken[] = []
  let lastScope: string | undefined
  let inBlockquote = false
  forEachPierreToken(tokenizer, lineIndex, tokenNames, (startIndex, endIndex, name) => {
    if (!inBlockquote && isBlockquoteMarkerToken(line, startIndex, endIndex, name)) {
      inBlockquote = true
    }
    const scope =
      inBlockquote && name === 'none' ? MARKDOWN_QUOTE_SCOPE : mapMarkdownTokenName(name)
    if (scope !== lastScope) {
      tokens.push({ startIndex, scopes: scope })
      lastScope = scope
    }
  })
  return tokens
}

export function createMarkdownTokensProviderFromRuntime(
  runtime: PierreRuntime
): Monaco.languages.TokensProvider {
  return createPierreTokensProviderFromRuntime(
    runtime,
    'markdown',
    mapMarkdownTokenName,
    readMarkdownLineTokens
  )
}

export async function createMarkdownTokensProvider(
  monaco: MonacoModule
): Promise<Monaco.languages.TokensProvider> {
  const [provider] = await Promise.all([
    createPierreTokensProvider('markdown', mapMarkdownTokenName, readMarkdownLineTokens),
    ensurePierreThemes(monaco)
  ])

  return provider
}
