import type * as Monaco from 'monaco-editor'

type MonarchLanguage = Monaco.languages.IMonarchLanguage

// Monaco does not know Postgres dollar quotes, so an apostrophe in `$q$Don't$q$` opens a string that runs on past the end.
// The body keeps its code colors, since it is often a function, but nothing opened in it may pass the closing tag.
function withDollarQuotes(language: MonarchLanguage): MonarchLanguage {
  const { root, string, comment, bracketedIdentifier, quotedIdentifier } = language.tokenizer
  return {
    ...language,
    tokenizer: {
      ...language.tokenizer,
      root: [[/\$([a-z_]\w*|)\$/, 'delimiter', '@dollarBody.$1'], ...root],
      dollarBody: [
        [/\$$S2\$/, 'delimiter', '@pop'],
        [/--.*?(?=\$$S2\$)/, 'comment'],
        // Monaco reads `END$$` as one word.
        [
          /(?:[a-z_@#][\w@#$]*?|\$)(?=\$$S2\$)/,
          { cases: { '@keywords': 'keyword', '@default': 'identifier' } }
        ],
        [/N?'/, 'string', '@dollarString.$S2'],
        [/\/\*/, 'comment.quote', '@dollarComment.$S2'],
        [/\[/, 'identifier.quote', '@dollarBracket.$S2'],
        [/"/, 'identifier.quote', '@dollarIdentifier.$S2'],
        { include: '@root' }
      ],
      dollarString: [[/[^']*?(?=\$$S2\$)/, 'string', '@pop'], ...string],
      dollarComment: [[/(?:(?!\*\/).)*?(?=\$$S2\$)/, 'comment', '@pop'], ...comment],
      dollarBracket: [[/[^\]]*?(?=\$$S2\$)/, 'identifier', '@pop'], ...bracketedIdentifier],
      dollarIdentifier: [[/[^"]*?(?=\$$S2\$)/, 'identifier', '@pop'], ...quotedIdentifier]
    }
  }
}

export function registerSqlLanguage(monaco: Pick<typeof Monaco, 'languages'>): void {
  // A later factory replaces the one Monaco's own SQL contribution registered.
  monaco.languages.registerTokensProviderFactory('sql', {
    create: async () => {
      const { language } = await import('monaco-editor/esm/vs/basic-languages/sql/sql.js')
      return withDollarQuotes(language)
    }
  })
}
