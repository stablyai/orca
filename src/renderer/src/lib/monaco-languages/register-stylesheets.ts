import type * as Monaco from 'monaco-editor'

export function registerStylesheetLanguages(monaco: {
  languages: Pick<typeof Monaco.languages, 'registerTokensProviderFactory'>
}): void {
  // A later factory replaces the one that Monaco's own contribution registered.
  monaco.languages.registerTokensProviderFactory('css', {
    create: async () => (await import('monaco-editor/esm/vs/basic-languages/css/css.js')).language
  })
  monaco.languages.registerTokensProviderFactory('scss', {
    create: async () => (await import('monaco-editor/esm/vs/basic-languages/scss/scss.js')).language
  })
  monaco.languages.registerTokensProviderFactory('less', {
    create: async () => (await import('monaco-editor/esm/vs/basic-languages/less/less.js')).language
  })
}
