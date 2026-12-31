import type * as Monaco from 'monaco-editor'

export function registerYamlLanguage(monaco: {
  languages: Pick<typeof Monaco.languages, 'registerTokensProviderFactory'>
}): void {
  // A later factory replaces the one Monaco's own YAML contribution registered.
  monaco.languages.registerTokensProviderFactory('yaml', {
    create: async () => {
      const { language } = await import('monaco-editor/esm/vs/basic-languages/yaml/yaml.js')
      return language
    }
  })
}
