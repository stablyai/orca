import type { LanguageRegistration } from 'shiki/core'

/** The markdown grammar's catch-all fence scope, emitted for labels it has no rule for. */
export const UNKNOWN_FENCE_LANGUAGE_SCOPE = 'fenced_code.block.language'

type FenceRule = LanguageRegistration['patterns'][number]

function fencePattern(marker: '`' | '~'): FenceRule {
  // Why: only backtick fences forbid backticks in their info string; tilde fences allow them.
  const infoString = marker === '`' ? '[^\\x60]*' : '.*'
  return {
    // The closing fence must repeat the opening character and be at least as long.
    begin: `(^|\\G)(\\s*)(${marker}{3,})\\s*(?i:(ets|arkts))((\\s+|[,:?{])${infoString})?$`,
    beginCaptures: {
      '3': { name: 'punctuation.definition.markdown' },
      '4': { name: UNKNOWN_FENCE_LANGUAGE_SCOPE },
      '5': { name: 'fenced_code.block.language.attributes.markdown' }
    },
    end: `(^|\\G)(\\2|\\s{0,3})(\\3${marker}*)\\s*$`,
    endCaptures: { '3': { name: 'punctuation.definition.markdown' } },
    name: 'markup.fenced_code.block.markdown',
    patterns: [{ include: 'source.ets' }]
  }
}

/**
 * Shiki's markdown grammar has no ArkTS fence and no patch hook, so an injection grammar adds one.
 * Its language capture keeps the unknown scope, which is what starts the lazy grammar load.
 */
export const ARKTS_MARKDOWN_FENCE_GRAMMAR: LanguageRegistration = {
  name: 'arkts-markdown-fence',
  scopeName: 'markdown.arkts.fence',
  repository: {},
  injectTo: ['text.html.markdown'],
  // Why: a fence inside another fenced block belongs to that block, not to a nested ArkTS region.
  injectionSelector: 'L:text.html.markdown - markup.fenced_code.block.markdown',
  patterns: [fencePattern('`'), fencePattern('~')]
}
