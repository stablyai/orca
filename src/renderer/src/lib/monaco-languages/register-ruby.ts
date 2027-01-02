import type * as Monaco from 'monaco-editor'

// Monaco's default word, plus the ? or ! that ends a Ruby method name (`x!=y` still compares `x`).
export const RUBY_WORD_PATTERN =
  /(-?\d*\.\d\w*)|([^`~!@#$%^&*()\-=+[{\]}\\|;:'",.<>/?\s]+(?:[?!](?!=))?)/g

type MonarchLanguage = Monaco.languages.IMonarchLanguage

// Each of these rules keeps Monaco from staying in a string or regexp after it has ended.
function withClosedRubyStrings(language: MonarchLanguage): MonarchLanguage {
  const { root, dodecl, modifier, dstring, sstring, pregexp } = language.tokenizer
  const next = '@division'
  return {
    ...language,
    keyword: new RegExp(language.keywords.join('|')),
    tokenizer: {
      ...language.tokenizer,
      root: [
        // An `end` without an open block is only a keyword; popping the last state would throw.
        [
          /(\s*)(end)(?![\w!?=])/,
          [
            'white',
            {
              cases: {
                '$S0==root': 'keyword',
                '@default': { token: 'keyword.$S2', next: '@pop' }
              }
            }
          ]
        ],
        { include: '@dividend' },
        ...root
      ],
      // The line-start rule stays first, or a line such as `a/b.each do` misses the reset.
      dodecl: [dodecl[0], { include: '@dividend' }, ...dodecl.slice(1)],
      // The brace in `"item#{'s' if many}"` ends the modifier too, or the string never ends.
      modifier: [
        modifier[0],
        [/(?=\})/, '', '@pop'],
        [/\{/, '@brackets', '@braces'],
        { include: '@dividend' },
        ...modifier.slice(1)
      ],
      // Braces of a block or hash in a modifier; they end with the line, as the modifier does.
      braces: [
        modifier[0],
        [/\{/, '@brackets', '@braces'],
        [/\}/, '@brackets', '@pop'],
        { include: '@root' }
      ],
      dividend: [
        // After a value, `/` divides, as in `prefix/"etc/app"`. Monaco starts a regexp there.
        [
          /(\s*)((?!@keyword\b)[a-zA-Z_$@]\w*[?!]?)(?=\/| +\/[ =])/,
          [
            'white',
            {
              cases: {
                '~[A-Z].*': { token: 'constructor.identifier', next },
                '~[$].*': { token: 'global.constant', next },
                '~@.*': { token: 'namespace.instance.identifier', next },
                '@builtins': { token: 'predefined', next },
                '@default': { token: 'identifier', next }
              }
            }
          ]
        ],
        [/[)\]}](?=\s*\/)/, { token: '@brackets', next }]
      ],
      division: [
        [/\s+/, 'white'],
        [/\/=?/, 'operator', '@pop']
      ],
      dstring: [
        [
          /"(?=\s*\/)/,
          {
            cases: {
              '$S3=="': { token: 'string.$S2.delim', switchTo: next },
              '@default': 'string.$S2'
            }
          }
        ],
        ...dstring
      ],
      sstring: [[/'(?=\s*\/)/, { token: 'string.$S2.delim', switchTo: next }], ...sstring],
      // In `%r{#{path}/}`, `#` does not start a comment that hides the closing brace.
      pregexp: [[/#(?=\{)/, 'regexp.escape', '@interpolated'], [/\\?#(?!\s)/, 'regexp'], ...pregexp]
    }
  }
}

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

export function registerRubyLanguage(monaco: {
  languages: Pick<
    typeof Monaco.languages,
    'registerTokensProviderFactory' | 'setLanguageConfiguration'
  >
}): void {
  monaco.languages.setLanguageConfiguration('ruby', { wordPattern: RUBY_WORD_PATTERN })
  // A later factory replaces the one Monaco's own Ruby contribution registered.
  monaco.languages.registerTokensProviderFactory('ruby', {
    create: async () => {
      const { language } = await import('monaco-editor/esm/vs/basic-languages/ruby/ruby.js')
      return withClosedRubyStrings(withQuotedRubyHeredocs(language))
    }
  })
}
