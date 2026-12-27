import type * as Monaco from 'monaco-editor'

export function registerJuliaLanguage(monaco: Pick<typeof Monaco, 'languages'>): void {
  monaco.languages.registerTokensProviderFactory('julia', {
    create: async () => {
      const { language } = await import('monaco-editor/esm/vs/basic-languages/julia/julia.js')
      // Julia allows newlines in ordinary double-quoted strings. Monaco's start-of-line
      // rule consumes the closing quote and every line after it as invalid.
      const { dsstring } = language.tokenizer
      const first = dsstring?.[0]
      if (
        !Array.isArray(first) ||
        !(first[0] instanceof RegExp) ||
        first[0].source !== '^.*' ||
        first[1] !== 'invalid'
      ) {
        return language
      }
      return {
        ...language,
        tokenizer: { ...language.tokenizer, dsstring: dsstring.slice(1) }
      }
    }
  })
}
