import type * as Monaco from 'monaco-editor'

type MonarchLanguage = Monaco.languages.IMonarchLanguage

// Monaco's HCL heredoc closes on any body line ending with the delimiter word, misses closing
// lines with trailing spaces, matches spaced `<<` expressions, and pops the full state stack.
function withHclHeredocs(language: MonarchLanguage): MonarchLanguage {
  return {
    ...language,
    tokenizer: {
      ...language.tokenizer,
      heredoc: [
        [
          /(<<-?)([a-zA-Z_][\w-]*)([ \t]*)$/,
          [
            'string.heredoc.delimiter',
            { token: 'string.heredoc.delimiter', next: '@heredocBody.$2' },
            ''
          ]
        ]
      ],
      heredocBody: [
        [/^([ \t]*)($S2)(?=[ \t]*$)/, ['', { token: 'string.heredoc.delimiter', next: '@pop' }]],
        [/.+/, 'string.heredoc']
      ]
    }
  }
}

export function registerHclLanguage(monaco: Pick<typeof Monaco, 'languages'>): void {
  // A later factory replaces the one Monaco's own HCL contribution registered.
  monaco.languages.registerTokensProviderFactory('hcl', {
    create: async () => {
      const { language } = await import('monaco-editor/esm/vs/basic-languages/hcl/hcl.js')
      return withHclHeredocs(language)
    }
  })
}
