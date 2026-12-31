import type * as Monaco from 'monaco-editor'

type MonarchLanguage = Monaco.languages.IMonarchLanguage

// Monaco has no heredoc rule for PHP, so an apostrophe in the body opens a string that runs on past the end.
function withPhpHeredocs(language: MonarchLanguage): MonarchLanguage {
  return {
    ...language,
    tokenizer: {
      ...language.tokenizer,
      phpRoot: [
        // A git conflict marker, `<<<<<<< HEAD`, is not a heredoc.
        [/^<{7}(?=\s)/, 'delimiter.php'],
        [
          /<<<[ \t]*(["']?)([a-zA-Z_\x80-\uffff][\w\x80-\uffff]*)\1$/,
          'string.php',
          '@phpHeredoc.$2'
        ],
        ...language.tokenizer.phpRoot
      ],
      phpHeredoc: [
        // The closing word may be indented and followed by code, such as `EOT;` or `EOT, $b)`.
        [/^[ \t]*$S2(?![\w\x80-\uffff])/, 'string.php', '@pop'],
        [/.+/, 'string.php']
      ]
    }
  }
}

export function registerPhpLanguage(monaco: Pick<typeof Monaco, 'languages'>): void {
  // A later factory replaces the one Monaco's own PHP contribution registered.
  monaco.languages.registerTokensProviderFactory('php', {
    create: async () => {
      const { language } = await import('monaco-editor/esm/vs/basic-languages/php/php.js')
      return withPhpHeredocs(language)
    }
  })
}
