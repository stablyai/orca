import type { LanguageRegistration } from 'shiki/core'

/** The markdown grammar's catch-all fence scope, emitted for labels it has no rule for. */
export const UNKNOWN_FENCE_LANGUAGE_SCOPE = 'fenced_code.block.language'

/**
 * Shiki's markdown grammar has no ArkTS fence and no patch hook, so an injection grammar adds one.
 * Its language capture keeps the unknown scope, which is what starts the lazy grammar load.
 */
export const ARKTS_MARKDOWN_FENCE_GRAMMAR: LanguageRegistration = {
  name: 'arkts-markdown-fence',
  scopeName: 'markdown.arkts.fence',
  repository: {},
  injectTo: ['text.html.markdown'],
  injectionSelector: 'L:text.html.markdown',
  patterns: [
    {
      begin: '(^|\\G)(\\s*)(`{3,}|~{3,})\\s*(?i:(ets|arkts))((\\s+|[,:?{])[^`]*)?$',
      beginCaptures: {
        '3': { name: 'punctuation.definition.markdown' },
        '4': { name: UNKNOWN_FENCE_LANGUAGE_SCOPE },
        '5': { name: 'fenced_code.block.language.attributes.markdown' }
      },
      end: '(^|\\G)(\\2|\\s{0,3})(\\3)\\s*$',
      endCaptures: { '3': { name: 'punctuation.definition.markdown' } },
      name: 'markup.fenced_code.block.markdown',
      patterns: [{ include: 'source.ets' }]
    }
  ]
}
