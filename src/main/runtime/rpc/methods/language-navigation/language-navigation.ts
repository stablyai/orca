import {
  languageNavigationRemoteQuerySchema,
  languageNavigationRemoteReleaseSchema
} from '../../../../../shared/language-navigation/language-navigation-contract'
import {
  LANGUAGE_NAVIGATION_UNAVAILABLE,
  queryWorkspaceLanguageNavigation
} from '../../../../language-navigation/workspace-language-navigation'
import { resolveBundledLanguageNavigationProvider } from '../../../../language-navigation/bundled-language-navigation-provider'
import { LanguageNavigationService } from '../../../../language-navigation/language-navigation-service'
import { defineMethod, type RpcContext } from '../../core'

const service = new LanguageNavigationService()

export const disposeRuntimeLanguageNavigation = (): Promise<void> => service.dispose()

function remoteClientId({ clientKind, pairedDeviceId, caller }: RpcContext, session: string) {
  if (
    clientKind === 'runtime' &&
    pairedDeviceId &&
    caller?.kind === 'paired-device' &&
    !caller.agent
  ) {
    return JSON.stringify([pairedDeviceId, session])
  }
  return null
}

export const LANGUAGE_NAVIGATION_METHODS = [
  defineMethod({
    name: 'languageNavigation.query',
    permission: 'workspace',
    params: languageNavigationRemoteQuerySchema,
    handler: async ({ clientSession, providerVersion, ...input }, context) => {
      const clientId = remoteClientId(context, clientSession)
      if (!clientId || context.signal?.aborted) {
        return LANGUAGE_NAVIGATION_UNAVAILABLE
      }
      try {
        const provider = await resolveBundledLanguageNavigationProvider(
          input.providerId,
          providerVersion
        )
        return provider
          ? await queryWorkspaceLanguageNavigation(
              service,
              context.runtime,
              clientId,
              input,
              provider,
              context.signal
            )
          : LANGUAGE_NAVIGATION_UNAVAILABLE
      } catch {
        return LANGUAGE_NAVIGATION_UNAVAILABLE
      }
    }
  }),
  defineMethod({
    name: 'languageNavigation.release',
    permission: 'workspace',
    params: languageNavigationRemoteReleaseSchema,
    handler: ({ workspaceId, clientSession, providerId }, context) => {
      const clientId = remoteClientId(context, clientSession)
      if (clientId) {
        void service.releaseWorkspace(clientId, workspaceId, providerId)
      }
      return null
    }
  })
]
