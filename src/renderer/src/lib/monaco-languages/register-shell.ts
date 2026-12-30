import type * as Monaco from 'monaco-editor'

type MonarchLanguage = Monaco.languages.IMonarchLanguage
type MonarchRule = Monaco.languages.IMonarchLanguageRule

// Monaco colors only a heredoc's opener, so an apostrophe in its body opens a string that runs on past the end.
// After an opener that may be a bit shift or quoted text, Monaco's own rules apply until its delimiter.
function withShellHeredocs(language: MonarchLanguage): MonarchLanguage {
  const { root, heredoc, parameterBodyParen } = language.tokenizer
  const text = 'string.heredoc'
  const delimiter = 'string.heredoc.delimiter'
  const end = { token: text, next: '@pop' }
  // Not an end to the shell, but a Justfile removes the indent first.
  const indentedEnd = { token: text, switchTo: '@unsupportedHeredoc.$S2' }
  const uncertainOpener = /(?=<<-?\s*["'\\]?([\w-]+))/
  const looseEnd = /^[\t ]*$S2(?=\s*$|[`)])/
  const stockRoot = root.map((rule): MonarchRule =>
    'include' in rule && rule.include === '@heredoc' ? { include: '@stockHeredoc' } : rule
  )
  return {
    ...language,
    // Shell is case-sensitive, and folding would stop an uppercase delimiter from matching its own state name.
    ignoreCase: false,
    tokenizer: {
      ...language.tokenizer,
      root: [
        [/^\s+(?=#!(?!.*\b(?:ba|da|k|z|a)?sh\b))/, 'white', '@otherLanguageRecipe'],
        [/\((?=\()/, '@brackets', '@arithmeticGroup'],
        [/\$(?=\[)/, 'delimiter', '@arithmeticStart'],
        [/\$\((?=\()/, 'variable', '@arithmeticExpansion'],
        ...root
      ],
      arithmetic: [
        [/\)(?=\))/, { token: '@brackets', next: '@pop' }],
        [/\(/, '@brackets', '@arithmeticGroup'],
        ...heredoc,
        ...root
      ],
      arithmeticGroup: [
        [/\(/, '@brackets', '@arithmeticGroup'],
        [/\)/, '@brackets', '@pop'],
        ...heredoc,
        ...root
      ],
      arithmeticStart: [[/\[/, { token: '@brackets', switchTo: '@arithmeticBracket' }]],
      arithmeticBracket: [
        [/\[/, '@brackets', '@arithmeticBracket'],
        [/\]/, '@brackets', '@pop'],
        ...heredoc,
        ...root
      ],
      // Monaco ends `$((` at the first `)`; what follows it is still arithmetic.
      arithmeticExpansion: [
        [/\)(?!\))/, { token: 'variable', switchTo: '@arithmetic' }],
        ...parameterBodyParen
      ],
      parameterBodyParen: [
        [/[^#:%*@\-!_)<]+/, 'variable'],
        [uncertainOpener, { token: '', switchTo: '@parenHeredoc.$1' }],
        ...parameterBodyParen
      ],
      // Monaco ends `$(` at the first `)`, which may be in the heredoc's body.
      parenHeredoc: [
        [looseEnd, { token: text, switchTo: '@parameterBodyParen' }],
        [/\)/, { token: 'variable', switchTo: '@unsupportedHeredoc.$S2' }],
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
      stockHeredoc: heredoc,
      // In another language's Justfile recipe, `<<` is a shift or an append. An unindented line ends the recipe.
      otherLanguageRecipe: [[/^(?=\S)/, { token: '', next: '@pop' }], ...stockRoot],
      unsupportedHeredoc: [[looseEnd, text, '@pop'], ...stockRoot],
      heredoc: [
        [
          /(<<-?)(\s*)(['"]?)([a-zA-Z_][\w-]*)(\3)(?=$|[\s;&|>](?:[^"'`\\()<\]]|(?<=[\s=>])(?:"[^"\\]*"|'[^']*'))*$)/,
          ['constants', 'white', delimiter, { token: text, next: '@heredocline.$4.$1' }, delimiter]
        ],
        [uncertainOpener, '', '@unsupportedHeredoc.$1'],
        ...heredoc
      ],
      // The rest of the opener's line is still code; the body starts on the next one.
      heredocline: [[/^/, { token: '', switchTo: '@heredocbody.$S2.$S3' }], ...root],
      // A closing `)` or backtick may follow the delimiter.
      heredocbody: [
        [/^[\w-]+(?=$|[`)])/, { cases: { '$0==$S2': end, '@default': text } }],
        [/^\t+$S2(?=$|[`)])/, { cases: { '$S3==<<-': end, '@default': indentedEnd } }],
        [/^\s+$S2(?=$|[`)])/, indentedEnd],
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
