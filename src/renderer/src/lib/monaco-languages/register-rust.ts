import type * as Monaco from 'monaco-editor'

type MonarchLanguage = Monaco.languages.IMonarchLanguage

// Monaco only matches `r#*"` raw strings and reads closing `#`s greedily, so `br#*"`/`cr#*"` or trailing `#`s leak past the string.
function withRustRawStrings(language: MonarchLanguage): MonarchLanguage {
  return {
    ...language,
    tokenizer: {
      ...language.tokenizer,
      root: [
        [/[bc]r(#*)"/, { token: 'string.quote', bracket: '@open', next: '@stringraw.$1' }],
        ...language.tokenizer.root
      ],
      stringraw: [
        [/[^"]+/, 'string'],
        [/"$S2/, { token: 'string.quote', bracket: '@close', next: '@pop' }],
        [/"/, 'string']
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
