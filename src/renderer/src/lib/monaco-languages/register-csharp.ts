import type * as Monaco from 'monaco-editor'

type MonarchLanguage = Monaco.languages.IMonarchLanguage

// Monaco misses C# 8+ `@$"` verbatim interpolated strings and C# 11+ raw string literals (`"""` / `$"""`).
function withCSharpRawAndVerbatimStrings(language: MonarchLanguage): MonarchLanguage {
  // Identifiers and whitespace never start a string, so matching them first keeps ordinary code fast.
  const [identifiers, whitespace, ...rest] = language.tokenizer.root
  return {
    ...language,
    tokenizer: {
      ...language.tokenizer,
      root: [
        identifiers,
        whitespace,
        [/@\$"/, { token: 'string.quote', next: '@litinterpstring' }],
        // The `$` bound keeps long `$` runs linear.
        [
          /\${0,9}("{3,})[ \t]*/,
          {
            cases: {
              '@eos': { token: 'string.quote', next: '@rawstring.$1' },
              '@default': { token: 'string.quote', next: '@rawstringLine.$1' }
            }
          }
        ],
        ...rest
      ],
      rawstring: [
        [/^([ \t]*)($S2)/, ['', { token: 'string.quote', next: '@pop' }]],
        [/.+/, 'string']
      ],
      rawstringLine: [
        [/^/, { token: '', next: '@pop' }],
        [/[^"]+/, 'string'],
        [/$S2/, { token: 'string.quote', next: '@pop' }],
        [/"+/, 'string']
      ]
    }
  }
}

export function registerCSharpLanguage(monaco: Pick<typeof Monaco, 'languages'>): void {
  // A later factory replaces the one Monaco's own C# contribution registered.
  monaco.languages.registerTokensProviderFactory('csharp', {
    create: async () => {
      const { language } = await import('monaco-editor/esm/vs/basic-languages/csharp/csharp.js')
      return withCSharpRawAndVerbatimStrings(language)
    }
  })
}
