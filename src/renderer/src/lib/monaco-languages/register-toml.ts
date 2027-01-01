import type * as Monaco from 'monaco-editor'

const TOML_LANGUAGE_ID = 'toml'

const tomlLanguageConfiguration: Monaco.languages.LanguageConfiguration = {
  comments: { lineComment: '#' },
  brackets: [
    ['{', '}'],
    ['[', ']'],
    ['(', ')']
  ],
  autoClosingPairs: [
    { open: '{', close: '}' },
    { open: '[', close: ']' },
    { open: '(', close: ')' },
    { open: '"', close: '"' },
    { open: "'", close: "'" }
  ]
}

export function registerTomlLanguage(monaco: {
  languages: Pick<
    typeof Monaco.languages,
    'register' | 'registerTokensProviderFactory' | 'setLanguageConfiguration'
  >
}): void {
  monaco.languages.register({ id: TOML_LANGUAGE_ID, extensions: ['.toml'], aliases: ['TOML'] })
  monaco.languages.setLanguageConfiguration(TOML_LANGUAGE_ID, tomlLanguageConfiguration)
  monaco.languages.registerTokensProviderFactory(TOML_LANGUAGE_ID, {
    create: async () => (await import('monaco-editor/esm/vs/basic-languages/ini/ini.js')).language
  })
}
