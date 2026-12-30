import type * as Monaco from 'monaco-editor'

type MonarchLanguage = Monaco.languages.IMonarchLanguage

// Monaco does not know Postgres dollar quotes, so the apostrophe in `$q$Don't$q$` opens a string that runs on past the end.
// Only one-line text with an unpaired apostrophe counts: `$$` also wraps function code, and is a delimiter in MySQL.
// A tag before punctuation is a template placeholder, like `$schema$.users`.
// The rest of the line must pair its apostrophes, or the closing tag is a placeholder inside a string: `$t$ = '$t$ x'`.
// The length limit keeps a long line full of placeholders fast.
const DOLLAR_QUOTED_TEXT =
  /\$([a-z_]\w*|)\$(?![.,;)])(?=.{0,1000}$)(?:(?!\$\1\$)[^'])*'(?:(?!\$\1\$)[^'])*(?:'(?:(?!\$\1\$)[^'])*'(?:(?!\$\1\$)[^'])*)*\$\1\$(?=[\s;,)\]|:]|$)(?=[^']*(?:'[^']*'[^']*)*$)/

function withDollarQuotedText(language: MonarchLanguage): MonarchLanguage {
  return {
    ...language,
    tokenizer: {
      ...language.tokenizer,
      root: [[DOLLAR_QUOTED_TEXT, 'string'], ...language.tokenizer.root]
    }
  }
}

export function registerSqlLanguage(monaco: Pick<typeof Monaco, 'languages'>): void {
  // A later factory replaces the one Monaco's own SQL contribution registered.
  monaco.languages.registerTokensProviderFactory('sql', {
    create: async () => {
      const { language } = await import('monaco-editor/esm/vs/basic-languages/sql/sql.js')
      return withDollarQuotedText(language)
    }
  })
}
