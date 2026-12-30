import type * as Monaco from 'monaco-editor'

type MonarchLanguage = Monaco.languages.IMonarchLanguage

// Monaco colors only a heredoc's opener, so an apostrophe in its body opens a string that runs on past the end.
// An opener that may be a bit shift or quoted text is left alone.
function withShellHeredocs(language: MonarchLanguage): MonarchLanguage {
  const { root, heredoc, parameterBodyParen } = language.tokenizer
  const text = 'string.heredoc'
  const delimiter = 'string.heredoc.delimiter'
  const end = { token: text, next: '@pop' }
  return {
    ...language,
    // Shell is case-sensitive, and folding would stop an uppercase delimiter from matching its own state name.
    ignoreCase: false,
    tokenizer: {
      ...language.tokenizer,
      root: [
        [/\((?=\()/, { token: '@brackets', next: '@arithmetic' }],
        [/\$\((?=\()/, 'variable', '@arithmeticExpansion'],
        ...root
      ],
      arithmetic: [
        [/\)(?=\))/, { token: '@brackets', next: '@pop' }],
        [/\(/, '@brackets'],
        ...heredoc,
        ...root
      ],
      // Monaco ends `$((` at the first `)`; what follows it is still arithmetic.
      arithmeticExpansion: [
        [/\)(?!\))/, { token: 'variable', switchTo: '@arithmetic' }],
        ...parameterBodyParen
      ],
      // Monaco's `@popall` here would also drop the heredoc whose opener is on this line.
      stringBody: [
        [/'/, 'string', '@pop'],
        [/[^']+/, 'string']
      ],
      dblStringBody: [
        [/"/, 'string', '@pop'],
        [/[^"]+/, 'string']
      ],
      heredoc: [
        [
          /(<<-?)(\s*)(['"]?)([a-zA-Z_][\w-]*)(\3)(?=$|[\s;&|>](?:[^"'`\\()<\]]|(?<=[\s=>])(?:"[^"\\]*"|'[^']*'))*$)/,
          ['constants', 'white', delimiter, { token: text, next: '@heredocline.$4.$1' }, delimiter]
        ],
        ...heredoc
      ],
      // The rest of the opener's line is still code; the body starts on the next one.
      heredocline: [[/^/, { token: '', switchTo: '@heredocbody.$S2.$S3' }], ...root],
      // A closing `)` or backtick may follow the delimiter.
      heredocbody: [
        [/^[\w-]+(?=$|[`)])/, { cases: { '$0==$S2': end, '@default': text } }],
        [/^\t+([\w-]+)(?=$|[`)])/, { cases: { '$S0==heredocbody.$1.<<-': end, '@default': text } }],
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
