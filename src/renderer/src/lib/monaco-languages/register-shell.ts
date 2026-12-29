import type * as Monaco from 'monaco-editor'

type MonarchLanguage = Monaco.languages.IMonarchLanguage

// Monaco colors only a heredoc's opener, so an apostrophe in its body opens a string that runs on past the end.
function withShellHeredocs(language: MonarchLanguage): MonarchLanguage {
  const delimiter = 'string.heredoc.delimiter'
  const text = 'string.heredoc'
  const start = { token: delimiter, next: '@heredocline.$4.$1' }
  const end = { token: delimiter, next: '@pop' }
  const body = { token: text, switchTo: '@heredocbody.$S2.$S3' }
  const line = '@heredocline.$S2.$S3'
  return {
    ...language,
    // Shell is case-sensitive, and folding would stop an uppercase delimiter from matching its own state name.
    ignoreCase: false,
    tokenizer: {
      ...language.tokenizer,
      root: [
        // `<<` is a bit shift in here, so these states have no heredoc rule.
        [/\((?=\()/, { token: '@brackets', next: '@arithmetic' }],
        [/\$\((?=\()/, 'variable', '@arithmeticExpansion'],
        ...language.tokenizer.root
      ],
      arithmetic: [
        [/\(/, { token: '@brackets', next: '@push' }],
        [/\)/, { token: '@brackets', next: '@pop' }],
        // A base such as `16#ff`, not a comment.
        [/<<|#/, 'delimiter'],
        { include: '@root' }
      ],
      arithmeticExpansion: [
        [/\(/, 'variable', '@push'],
        [/\)/, 'variable', '@pop'],
        [/[^#:%*@\-!_()]+/, 'variable'],
        [/./, 'delimiter']
      ],
      // Monaco's `@popall` here would also drop the heredoc that a string on the opener's line is waiting for.
      stringBody: [
        [/'/, 'string', '@pop'],
        [/./, 'string']
      ],
      dblStringBody: [
        [/"/, 'string', '@pop'],
        [/./, 'string']
      ],
      // States are named after the delimiter ($S2) and operator ($S3). A delimiter must be a whole word: a partial one never ends.
      heredoc: [
        [/<<</, 'constants'],
        [/(<<-?)(\s*)(\\?)(\w[\w-]*)(?=[\s;&|<>()]|$)/, ['constants', 'white', delimiter, start]],
        [
          /(<<-?)(\s*)(['"])(\w[\w-]*)(\3)(?=[\s;&|<>()]|$)/,
          ['constants', 'white', delimiter, delimiter, start]
        ]
      ],
      // The rest of the opener's line is still code; the body starts on the next one.
      heredocline: [
        [/^$S2$/, end],
        [/^\t+$S2$/, { cases: { '$S3==<<-': end, '@default': body } }],
        [/^.*$/, body],
        [/\\$/, { token: '', switchTo: '@heredoccontinuation.$S2.$S3' }],
        [/<<-?/, 'constants'],
        { include: '@root' }
      ],
      // After a trailing `\` the next line is code too. Its first token leads back to heredocline.
      heredoccontinuation: [
        [/\\$/, ''],
        [/\s+/, { token: 'white', switchTo: line }],
        [
          /[a-zA-Z][\w-]*/,
          {
            cases: {
              '@keywords': { token: 'keyword', switchTo: line },
              '@builtins': { token: 'type.identifier', switchTo: line },
              '@default': { token: '', switchTo: line }
            }
          }
        ],
        [
          /(')([^']*)/,
          [
            { token: 'string', switchTo: line },
            { token: 'string', next: '@stringBody' }
          ]
        ],
        [
          /(")([^"]*)/,
          [
            { token: 'string', switchTo: line },
            { token: 'string', next: '@dblStringBody' }
          ]
        ],
        [/\$\w+/, { token: 'variable', switchTo: line }],
        [/./, { token: 'delimiter', switchTo: line }]
      ],
      heredocbody: [
        [/^$S2$/, end],
        [/^\t+$S2$/, { cases: { '$S3==<<-': end, '@default': text } }],
        [/.+/, text]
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
