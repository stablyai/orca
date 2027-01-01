import type * as Monaco from 'monaco-editor'

type MonarchLanguage = Monaco.languages.IMonarchLanguage

// Monaco tells a property from a selector by what follows the colon on its line, so `transition:` alone was
// a selector. Only a name that starts its line counts: `@media (min-width:` can also end in a colon.
function withValuesOnNextLine(
  language: MonarchLanguage,
  state: 'root' | 'selectorbody',
  valueRules: Monaco.languages.IMonarchLanguageRule[]
): MonarchLanguage {
  return {
    ...language,
    tokenizer: {
      ...language.tokenizer,
      [state]: [
        [/^\s*(?:[\w*-]|\\.)+\s*:$/, 'attribute.name', '@valueOnNextLine'],
        ...language.tokenizer[state]
      ],
      valueOnNextLine: [
        // The value is not written yet: the next line is another declaration or opens a block.
        [
          /^(?=\s*(?:[\w$@*-]|\\.)+\s*:(?:\s|$|(?<!progid:)(?!\/\/)[^;{}]*;)|\s*@(?:include|extend)\b|(?:.*[^#@])?\{)/,
          { token: '', next: '@pop' }
        ],
        ...valueRules
      ]
    }
  }
}

const cssValue: Monaco.languages.IMonarchLanguageRule[] = [
  // An unclosed quote ends with its line.
  [/"(?:[^"\\]|\\.)*$|'(?:[^'\\]|\\.)*$/, 'string'],
  { include: '@rulevalue' }
]

// Monaco's Less ends a value at the `//` or `;` of an unquoted URL, which hides the closing `)`.
function withUnquotedUrls(language: MonarchLanguage): MonarchLanguage {
  return {
    ...language,
    tokenizer: {
      ...language.tokenizer,
      attribute: [
        [/url\((?=.*\))(?=[^"')]*(?:\/\/|;))/, { token: 'tag', next: '@urldeclaration' }],
        ...language.tokenizer.attribute
      ]
    }
  }
}

export function registerStylesheetLanguages(monaco: {
  languages: Pick<typeof Monaco.languages, 'registerTokensProviderFactory'>
}): void {
  // A later factory replaces the one that Monaco's own contribution registered.
  monaco.languages.registerTokensProviderFactory('css', {
    create: async () => {
      const { language } = await import('monaco-editor/esm/vs/basic-languages/css/css.js')
      return withValuesOnNextLine(language, 'selectorbody', cssValue)
    }
  })
  monaco.languages.registerTokensProviderFactory('scss', {
    create: async () => {
      const { language } = await import('monaco-editor/esm/vs/basic-languages/scss/scss.js')
      return withValuesOnNextLine(language, 'selectorbody', cssValue)
    }
  })
  monaco.languages.registerTokensProviderFactory('less', {
    create: async () => {
      const { language } = await import('monaco-editor/esm/vs/basic-languages/less/less.js')
      return withValuesOnNextLine(withUnquotedUrls(language), 'root', [
        [/url\((?=\s*(?:[^\s"']|$))/, { token: 'tag', next: '@urldeclaration' }],
        { include: '@attribute' }
      ])
    }
  })
}
