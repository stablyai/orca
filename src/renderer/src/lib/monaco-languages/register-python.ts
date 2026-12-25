import type * as Monaco from 'monaco-editor'

export function registerPythonLanguage(monaco: Pick<typeof Monaco, 'languages'>): void {
  monaco.languages.registerTokensProviderFactory('python', {
    create: async () => {
      try {
        const { createPierreTokensProvider } = await import('./pierre-token-provider')
        return await createPierreTokensProvider('python')
      } catch {
        const { language } = await import('monaco-editor/esm/vs/basic-languages/python/python.js')
        return language
      }
    }
  })
}
