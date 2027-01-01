import type * as Monaco from 'monaco-editor'

type MonarchLanguage = Monaco.languages.IMonarchLanguage

// Monaco parses backslash escapes inside Kotlin raw strings (`"""..."""`) and closes on only the
// first three quotes, so trailing backslashes or 4+ closing quotes leak string state past the literal.
function withKotlinRawStrings(language: MonarchLanguage): MonarchLanguage {
  return {
    ...language,
    tokenizer: {
      ...language.tokenizer,
      multistring: [
        [/[^"]+/, 'string'],
        [/"{3,}/, 'string', '@pop'],
        [/"/, 'string']
      ]
    }
  }
}

export function registerKotlinLanguage(monaco: Pick<typeof Monaco, 'languages'>): void {
  // A later factory replaces the one Monaco's own Kotlin contribution registered.
  monaco.languages.registerTokensProviderFactory('kotlin', {
    create: async () => {
      const { language } = await import('monaco-editor/esm/vs/basic-languages/kotlin/kotlin.js')
      return withKotlinRawStrings(language)
    }
  })
}
