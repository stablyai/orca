import type * as Monaco from 'monaco-editor'

// Monaco's default word, plus the ? or ! that ends a Ruby method name (`x!=y` still compares `x`).
export const RUBY_WORD_PATTERN =
  /(-?\d*\.\d\w*)|([^`~!@#$%^&*()\-=+[{\]}\\|;:'",.<>/?\s]+(?:[?!](?!=))?)/g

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
        // A body line that is the closing word in quotes is still text.
        [/^\s*['"`].*$/, text],
        [
          /^(\s*)(.+)$/,
          {
            // `$S0` is the full state name; `$S2` would cut a delimiter at its first dot.
            cases: {
              '$S0==heredoc.$2': end,
              "$S0==heredoc.'$2'": end,
              '$S0==heredoc."$2"': end,
              '$S0==heredoc.`$2`': end,
              '@default': text
            }
          }
        ]
      ]
    }
  }
}

export function registerRubyLanguage(monaco: Pick<typeof Monaco, 'languages'>): void {
  monaco.languages.setLanguageConfiguration('ruby', { wordPattern: RUBY_WORD_PATTERN })
  // A later factory replaces the one Monaco's own Ruby contribution registered.
  monaco.languages.registerTokensProviderFactory('ruby', {
    create: async () => {
      const { language } = await import('monaco-editor/esm/vs/basic-languages/ruby/ruby.js')
      return withQuotedRubyHeredocs(language)
    }
  })
}
