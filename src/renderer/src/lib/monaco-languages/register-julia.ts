import type * as Monaco from 'monaco-editor'

type MonarchLanguage = Monaco.languages.IMonarchLanguage

// Monaco marks a string's second line invalid and never sees its closing quote; Julia allows newlines there.
function withMultilineJuliaStrings(language: MonarchLanguage): MonarchLanguage {
  const tokenizer = { ...language.tokenizer }
  for (const state of ['dsstring', 'rsstring', 'sregexp']) {
    tokenizer[state] = tokenizer[state].filter(
      (rule) => !(Array.isArray(rule) && rule[1] === 'invalid')
    )
  }
  return { ...language, tokenizer }
}

export function registerJuliaLanguage(monaco: Pick<typeof Monaco, 'languages'>): void {
  // A later factory replaces the one Monaco's own Julia contribution registered.
  monaco.languages.registerTokensProviderFactory('julia', {
    create: async () => {
      const { language } = await import('monaco-editor/esm/vs/basic-languages/julia/julia.js')
      return withMultilineJuliaStrings(language)
    }
  })
}
