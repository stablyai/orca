import type * as Monaco from 'monaco-editor'

type MonarchLanguage = Monaco.languages.IMonarchLanguage

// Monaco misses C# 8+ `@$"` verbatim interpolated strings and C# 11+ raw string literals (`"""` / `$"""`).
function withCSharpRawAndVerbatimStrings(language: MonarchLanguage): MonarchLanguage {
  return {
    ...language,
    tokenizer: {
      ...language.tokenizer,
      root: [
        [/@\$"/, { token: 'string.quote', next: '@litinterpstring' }],
        [
          /(\$*)("{3,})([ \t]*)$/,
          ['string.quote', { token: 'string.quote', next: '@rawstring.$2' }, '']
        ],
        [/\$*("{3,})/, { token: 'string.quote', next: '@rawstringLine.$1' }],
        // Consume failed `$$` runs at once so raw-string openers don't retry at every suffix.
        [/\$\$+/, ''],
        ...language.tokenizer.root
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
