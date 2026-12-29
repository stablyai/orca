import type * as Monaco from 'monaco-editor'

type MonarchLanguage = Monaco.languages.IMonarchLanguage

// Monaco colors only a heredoc's opener, so an apostrophe in its body opens a string that runs on past the end.
function withShellHeredocs(language: MonarchLanguage): MonarchLanguage {
  const delimiter = 'string.heredoc.delimiter'
  const text = 'string.heredoc'
  const start = { token: delimiter, next: '@heredocline.$1.$4' }
  const end = { token: delimiter, next: '@pop' }
  const body = { token: text, switchTo: '@heredocbody.$S0' }
  const first = { token: text, switchTo: '@heredocfirst.$S2.$S3.$S4.$S5' }
  const second = { token: delimiter, switchTo: '@heredocbody.heredocline.$S4.$S5' }
  return {
    ...language,
    // Shell is case-sensitive, and folding would stop an uppercase delimiter from matching its own state name.
    ignoreCase: false,
    tokenizer: {
      ...language.tokenizer,
      root: [
        // Escaped quotes and brackets open nothing.
        [/\\[^\w\s]/, ''],
        // Neither does a bracket in an unquoted regex.
        [/(=~)(\s+)((?:\\.|[^\s"'$\\])+)/, ['delimiter', 'white', '']],
        // `<<` is a bit shift in a subscript and in the arithmetic states, not a heredoc.
        [/[a-zA-Z_]\w*\[[^[\]<]*<<[^\]]*\]/, ''],
        [/\$\[/, 'variable', '@arithmeticBrackets'],
        [/\((?=\()/, { token: '@brackets', next: '@arithmetic' }],
        [/\$\((?=\()/, 'variable', '@arithmeticExpansion'],
        ...language.tokenizer.root
      ],
      arithmetic: [
        [/\(/, { token: '@brackets', next: '@push' }],
        [/\)/, { token: '@brackets', next: '@pop' }],
        // `((` can also open two subshells, which may hold comments. `16#ff` is a number.
        [/^#.*$/, 'comment'],
        [/(\s+)(#.*)$/, ['white', 'comment']],
        [/<<|#/, 'delimiter'],
        { include: '@root' }
      ],
      arithmeticExpansion: [
        [/\$\((?!\()/, 'variable', '@parameterBodyParen'],
        { include: '@command' }
      ],
      arithmeticBrackets: [
        [/\[/, 'variable', '@push'],
        [/\]/, 'variable', '@pop'],
        [/[^[\]]+/, 'variable']
      ],
      parameterBodyParen: [
        [/\((?=\()/, 'variable', '@arithmeticExpansion'],
        [/\$\((?=\()/, 'variable', '@arithmeticExpansion'],
        { include: '@heredoc' },
        { include: '@command' }
      ],
      // Monaco ends `$(...)` at the first `)`, even one in quotes or nested brackets.
      command: [
        [/\$'/, 'variable', '@parameterBodyQuote'],
        [/\$\{/, 'variable', '@parameterBodyCurlyBrace'],
        [/\\./, 'variable'],
        [/'/, 'string', '@stringBody'],
        [/"/, 'string', '@dblStringBody'],
        [/\(/, 'variable', '@push'],
        [/\)/, 'variable', '@pop'],
        [/^#.*$/, 'comment'],
        [/(\s+)(#.*)$/, ['white', 'comment']],
        [/[#:%*@\-!_]/, 'delimiter'],
        [/\s+|[^\s#:%*@\-!_()<$"'\\]+|./, 'variable']
      ],
      parameterBodyCurlyBrace: [
        [/\\./, 'variable'],
        [/\$\{/, 'variable', '@push'],
        [/"/, 'string', '@dblStringBody'],
        [/'[^']*'/, 'variable'],
        [/\}/, 'variable', '@pop'],
        [/[#:%*@\-!_]/, 'delimiter'],
        [/[^#:%*@\-!_}$"'\\]+|./, 'variable']
      ],
      parameterBodyQuote: [
        [/\\./, 'variable'],
        [/[^#:%*@\-!_'\\]+/, 'variable'],
        [/[#:%*@\-!_]/, 'delimiter'],
        [/'/, 'variable', '@pop']
      ],
      // Monaco's `@popall` here would also drop the heredoc that a string on the opener's line is waiting for.
      stringBody: [
        [/'/, 'string', '@pop'],
        [/[^']+/, 'string']
      ],
      // Quotes inside `$()`, `${}` or backticks don't end the string around them.
      dblStringBody: [[/"/, 'string', '@pop'], { include: '@stringText' }],
      stringText: [
        [/\$\((?=\()/, 'string', '@stringArithmetic'],
        [/\\./, 'string'],
        [/\$\(/, 'string', '@stringCommand'],
        [/\$\{/, 'string', '@stringParameter'],
        [/`/, 'string', '@stringBacktick'],
        [/[^\\$`"'(){}<#\s]+|\s+|./, 'string']
      ],
      stringParameter: [
        [/\}/, 'string', '@pop'],
        [/"/, 'string', '@dblStringBody'],
        { include: '@stringText' }
      ],
      stringBacktick: [
        [/`/, 'string', '@pop'],
        [/"/, 'string', '@dblStringBody'],
        [/'/, 'string', '@stringBody'],
        { include: '@stringText' }
      ],
      stringArithmetic: [
        [/\(/, 'string', '@push'],
        [/\)/, 'string', '@pop'],
        [/"/, 'string', '@dblStringBody'],
        { include: '@stringText' }
      ],
      stringAnsi: [
        [/\\./, 'string'],
        [/'/, 'string', '@pop'],
        [/[^'\\]+/, 'string']
      ],
      stringCommand: [
        [/\((?=\()/, 'string', '@stringArithmetic'],
        [/\$'/, 'string', '@stringAnsi'],
        { include: '@heredoc' },
        [/\(/, 'string', '@push'],
        [/\)/, 'string', '@pop'],
        [/"/, 'string', '@dblStringBody'],
        [/'/, 'string', '@stringBody'],
        [/^#.*$/, 'string'],
        [/\s+#.*$/, 'string'],
        { include: '@stringText' }
      ],
      // A delimiter must be a whole word: a partial one never ends.
      heredoc: [
        [/<<</, 'constants'],
        [
          /(<<-?)(\s*)(\\?)([\w.][\w.-]*)(?=[\s;&|<>()]|\\?$)/,
          ['constants', 'white', delimiter, start]
        ],
        [
          /(<<-?)(\s*)(['"])([^'"`)]+)(\3)(?=[\s;&|<>()]|\\?$)/,
          ['constants', 'white', delimiter, delimiter, start]
        ]
      ],
      // The state name holds the operator and delimiter. Comparing all of it ($S0) allows a delimiter with dots.
      // The rest of the opener's line is still code; the body starts on the next one.
      heredocline: [
        [/^\t+([^\t].*)$/, { cases: { '$S0==heredocline.<<-.$1': end, '@default': body } }],
        [/^(.*)$/, { cases: { '$S0==heredocline.$S2.$1': end, '@default': body } }],
        // A second heredoc, whose body follows the first one's.
        [
          /(<<-?)(\s*)(['"]?)([\w-]+)(\3)(?=[\s;&|<>()]|\\?$)/,
          [
            'constants',
            'white',
            delimiter,
            {
              cases: {
                '$S0==heredocline.$S2.$S3': {
                  token: delimiter,
                  switchTo: '@heredoctwo.$S2.$S3.$1.$4'
                },
                '@default': delimiter
              }
            },
            delimiter
          ]
        ],
        { include: '@heredoccode' }
      ],
      heredoctwo: [
        [
          /^\t+([^\t].*)$/,
          { cases: { '$S0==heredoctwo.<<-.$1.$S4.$S5': second, '@default': first } }
        ],
        [/^(.*)$/, { cases: { '$S0==heredoctwo.$S2.$1.$S4.$S5': second, '@default': first } }],
        { include: '@heredoccode' }
      ],
      heredocfirst: [
        [
          /^\t+([^\t].*)$/,
          { cases: { '$S0==heredocfirst.<<-.$1.$S4.$S5': second, '@default': text } }
        ],
        [/^(.+)$/, { cases: { '$S0==heredocfirst.$S2.$1.$S4.$S5': second, '@default': text } }]
      ],
      heredoccode: [
        [/\\$/, '', '@heredoccontinuation'],
        [/<<-?/, 'constants'],
        { include: '@root' }
      ],
      // After a trailing `\` the next line is code too, so its first token must not start the body.
      heredoccontinuation: [
        [/^$/, '', '@pop'],
        [/\\$/, ''],
        [/#.*$/, 'comment', '@pop'],
        [/\s+/, 'white', '@pop'],
        [
          /[a-zA-Z][\w-]*/,
          {
            cases: {
              '@keywords': { token: 'keyword', next: '@pop' },
              '@builtins': { token: 'type.identifier', next: '@pop' },
              '@default': { token: '', next: '@pop' }
            }
          }
        ],
        [/\$\{/, { token: 'variable', switchTo: '@parameterBodyCurlyBrace' }],
        [/\$\((?!\()/, { token: 'variable', switchTo: '@parameterBodyParen' }],
        [/'/, { token: 'string', switchTo: '@stringBody' }],
        [/"/, { token: 'string', switchTo: '@dblStringBody' }],
        [/\$\w+/, 'variable', '@pop'],
        [/\\?./, 'delimiter', '@pop']
      ],
      // A closing backtick or `)` may follow the delimiter.
      heredocbody: [
        [
          /^\t+([^\t].*?)(?=[`)]|$)/,
          { cases: { '$S0==heredocbody.heredocline.<<-.$1': end, '@default': text } }
        ],
        [
          /^(.+?)(?=[`)]|$)/,
          { cases: { '$S0==heredocbody.heredocline.$S3.$1': end, '@default': text } }
        ],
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
