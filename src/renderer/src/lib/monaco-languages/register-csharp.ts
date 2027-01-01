import type * as Monaco from 'monaco-editor'

type MonarchLanguage = Monaco.languages.IMonarchLanguage

// Monaco misses C# 8+ `@$"` verbatim interpolated strings and C# 11+ raw string literals (`"""` / `$"""`).
function withCSharpRawAndVerbatimStrings(language: MonarchLanguage): MonarchLanguage {
  const { root } = language.tokenizer
  // Monaco's earlier rules never match a string opener, so trying ours after them keeps ordinary code fast.
  const firstStringRule = 11
  return {
    ...language,
    tokenizer: {
      ...language.tokenizer,
      root: [
        ...root.slice(0, firstStringRule),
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
        ...root.slice(firstStringRule)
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
