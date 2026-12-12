import type * as Monaco from 'monaco-editor'
import type { Lang } from '@pierre/highlights/core'

type MonacoModule = Pick<typeof Monaco, 'languages'>

export type PierreLanguageRegistration = {
  language: Monaco.languages.ILanguageExtensionPoint
  pierreLang: Lang
  configuration?: Monaco.languages.LanguageConfiguration
  prepareLine?: (line: string) => string
  mapTokenName?: (tokenName: string) => string
}

export function registerPierreLanguage(
  monaco: MonacoModule,
  registration: PierreLanguageRegistration
): void {
  const languageAlreadyRegistered = monaco.languages
    .getLanguages()
    .some((language) => language.id === registration.language.id)
  if (languageAlreadyRegistered) {
    return
  }

  monaco.languages.register(registration.language)
  if (registration.configuration) {
    monaco.languages.setLanguageConfiguration(registration.language.id, registration.configuration)
  }

  let tokensProviderPromise: Promise<Monaco.languages.TokensProvider> | undefined
  monaco.languages.registerTokensProviderFactory(registration.language.id, {
    create: () => {
      tokensProviderPromise ??= import('./pierre-token-provider')
        .then(({ createPierreTokensProvider, defaultPierreScopeMapper }) =>
          createPierreTokensProvider(
            registration.pierreLang,
            registration.mapTokenName ?? defaultPierreScopeMapper(registration.language.id),
            registration.prepareLine
          )
        )
        .catch((error: unknown) => {
          tokensProviderPromise = undefined
          throw error
        })
      return tokensProviderPromise
    }
  })
}
