import type * as Monaco from 'monaco-editor'

type MonarchLanguage = Monaco.languages.IMonarchLanguage

// Monaco colors only a heredoc's opener, so an apostrophe in its body opens a string that runs on past the end.
function withShellHeredocs(language: MonarchLanguage): MonarchLanguage {
  const delimiter = 'string.heredoc.delimiter'
  return {
    ...language,
    // Shell is case-sensitive, and folding would stop an uppercase delimiter from matching its own state name.
    ignoreCase: false,
    tokenizer: {
      ...language.tokenizer,
      // Monaco's `@popall` here would also drop the heredoc that a string on the opener's line is waiting for.
      stringBody: [
        [/'/, 'string', '@pop'],
        [/./, 'string']
      ],
      dblStringBody: [
        [/"/, 'string', '@pop'],
        [/./, 'string']
      ],
      heredoc: [
        [/<<</, 'constants'],
        // `))` later on the line means a bit shift, as in `(( 1 << n ))`.
        [
          /(<<-?)(\s*)(\\?)([A-Za-z_][\w-]*)(?!.*\)\))/,
          ['constants', 'white', delimiter, { token: delimiter, next: '@heredocline.$4' }]
        ],
        [
          /(<<-?)(\s*)(['"])([A-Za-z_][\w-]*)(\3)/,
          [
            'constants',
            'white',
            delimiter,
            delimiter,
            { token: delimiter, next: '@heredocline.$4' }
          ]
        ]
      ],
      // The rest of the opener's line is still code; the body ($S2 = delimiter) starts on the next one.
      heredocline: [
        [/^\t*$S2$/, { token: delimiter, next: '@pop' }],
        [/^.*$/, { token: 'string.heredoc', switchTo: '@heredocbody.$S2' }],
        [/<<-?/, 'constants'],
        { include: '@root' }
      ],
      heredocbody: [
        [/^\t*$S2$/, { token: delimiter, next: '@pop' }],
        [/.+/, 'string.heredoc']
      ]
    }
  }
}

export function registerShellLanguage(monaco: Pick<typeof Monaco, 'languages'>): void {
  // A later factory replaces the one Monaco's own shell contribution registered.
  monaco.languages.registerTokensProviderFactory('shell', {
    create: async () => {
      const { language } = await import('monaco-editor/esm/vs/basic-languages/shell/shell.js')
      return withShellHeredocs(language)
    }
  })
}
