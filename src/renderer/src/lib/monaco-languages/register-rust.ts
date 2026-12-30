import type * as Monaco from 'monaco-editor'

type MonarchLanguage = Monaco.languages.IMonarchLanguage

// Monaco only matches `r#*"` raw strings, so `br#*"` and `cr#*"` open a normal string whose escapes or quotes run past the end.
function withRustRawStrings(language: MonarchLanguage): MonarchLanguage {
  return {
    ...language,
    tokenizer: {
      ...language.tokenizer,
      root: [
        [/[bc]r(#*)"/, { token: 'string.quote', bracket: '@open', next: '@stringraw.$1' }],
        ...language.tokenizer.root
      ]
    }
  }
}

export function registerRustLanguage(monaco: Pick<typeof Monaco, 'languages'>): void {
  // A later factory replaces the one Monaco's own Rust contribution registered.
  monaco.languages.registerTokensProviderFactory('rust', {
    create: async () => {
      const { language } = await import('monaco-editor/esm/vs/basic-languages/rust/rust.js')
      return withRustRawStrings(language)
    }
  })
}
