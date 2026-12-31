import type * as Monaco from 'monaco-editor'

type MonarchLanguage = Monaco.languages.IMonarchLanguage

// Monaco's Scala root rule matches `/\bf""""/` (four quotes), so `f"""..."""` strings miss `@fstringt` and leak or lose interpolation highlighting.
function withScalaTripleQuotedFStrings(language: MonarchLanguage): MonarchLanguage {
  return {
    ...language,
    tokenizer: {
      ...language.tokenizer,
      root: [
        [/\bf"""/, { token: 'string.quote', bracket: '@open', next: '@fstringt' }],
        ...language.tokenizer.root
      ],
      // Monaco's `@fstringt` reads plain text one character at a time.
      fstringt: [[/[^\\"$%]+/, 'string'], ...language.tokenizer.fstringt]
    }
  }
}

export function registerScalaLanguage(monaco: Pick<typeof Monaco, 'languages'>): void {
  // A later factory replaces the one Monaco's own Scala contribution registered.
  monaco.languages.registerTokensProviderFactory('scala', {
    create: async () => {
      const { language } = await import('monaco-editor/esm/vs/basic-languages/scala/scala.js')
      return withScalaTripleQuotedFStrings(language)
    }
  })
}
