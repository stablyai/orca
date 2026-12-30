import type * as Monaco from 'monaco-editor'

type MonarchLanguage = Monaco.languages.IMonarchLanguage

// Monaco keeps the quotes of `<<~'SQL'` in the state name, so the plain `SQL` line never ends the heredoc.
function withQuotedRubyHeredocs(language: MonarchLanguage): MonarchLanguage {
  const text = 'string.heredoc'
  const end = [text, { token: 'string.heredoc.delimiter', next: '@pop' }]
  return {
    ...language,
    tokenizer: {
      ...language.tokenizer,
      heredoc: [
        [
          /^(\s*)(\w+)$/,
          {
            cases: {
              '$S2==$2': end,
              "$S2=='$2'": end,
              '$S2=="$2"': end,
              '$S2==`$2`': end,
              '@default': [text, text]
            }
          }
        ],
        [/.*/, text]
      ]
    }
  }
}

export function registerRubyLanguage(monaco: Pick<typeof Monaco, 'languages'>): void {
  // A later factory replaces the one Monaco's own Ruby contribution registered.
  monaco.languages.registerTokensProviderFactory('ruby', {
    create: async () => {
      const { language } = await import('monaco-editor/esm/vs/basic-languages/ruby/ruby.js')
      return withQuotedRubyHeredocs(language)
    }
  })
}
