import {
  BotProviderCreate,
  BotProviderDelete,
  BotProviderDeleteCredential,
  BotProviderSetCredential,
  BotProviderTestConnection,
  BotProviderUpdate,
  BotProvidersList
} from '../../../../shared/rpc-contract/bot-provider-params'
import { isBotProviderError } from '../../../../shared/bots/bot-provider-errors'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { testBotProviderConnection } from '../../../bots/bot-provider-connection-test'
import { createHostBotProviderServices } from '../../../bots/bot-provider-store'
import { defineMethod, InvalidArgumentError } from '../core'
import { ownerOnly } from './bots-caller-gates'

function mapProviderError(error: unknown): never {
  if (isBotProviderError(error)) {
    throw new InvalidArgumentError(`[${error.code}] ${error.message}`)
  }
  throw error
}

export const BOT_PROVIDER_METHODS = [
  defineMethod({
    name: 'bots.providers.list',
    permission: 'workspace',
    params: BotProvidersList,
    handler: (params) => {
      const { providers } = createHostBotProviderServices()
      return {
        providers: providers.listPublic(params.executionHostId ?? LOCAL_EXECUTION_HOST_ID)
      }
    }
  }),
  defineMethod({
    name: 'bots.providers.create',
    permission: 'workspace',
    params: BotProviderCreate,
    handler: (params, context) => {
      ownerOnly(context, 'Only the owner can create bot providers.')
      const { providers, credentials } = createHostBotProviderServices()
      const executionHostId = params.executionHostId ?? LOCAL_EXECUTION_HOST_ID
      try {
        const created = providers.create({
          displayName: params.displayName,
          adapter: params.adapter,
          protocol: params.protocol,
          baseUrl: params.baseUrl,
          defaultModel: params.defaultModel
        })
        if (params.apiKey?.trim()) {
          try {
            credentials.save({
              providerId: created.id,
              credentialRef: created.credentialRef,
              executionHostId,
              apiKey: params.apiKey
            })
          } catch (credError) {
            providers.delete(created.id, { executionHostId })
            throw credError
          }
        }
        return { provider: providers.toPublicView(created, executionHostId) }
      } catch (error) {
        mapProviderError(error)
      }
    }
  }),
  defineMethod({
    name: 'bots.providers.update',
    permission: 'workspace',
    params: BotProviderUpdate,
    handler: (params, context) => {
      ownerOnly(context, 'Only the owner can update bot providers.')
      const { providers } = createHostBotProviderServices()
      const executionHostId = params.executionHostId ?? LOCAL_EXECUTION_HOST_ID
      try {
        const updated = providers.update(params.providerId, {
          displayName: params.displayName,
          baseUrl: params.baseUrl,
          defaultModel: params.defaultModel
        })
        return { provider: providers.toPublicView(updated, executionHostId) }
      } catch (error) {
        mapProviderError(error)
      }
    }
  }),
  defineMethod({
    name: 'bots.providers.delete',
    permission: 'workspace',
    params: BotProviderDelete,
    handler: (params, context) => {
      ownerOnly(context, 'Only the owner can delete bot providers.')
      const { providers } = createHostBotProviderServices()
      const executionHostId = params.executionHostId ?? LOCAL_EXECUTION_HOST_ID
      try {
        providers.delete(params.providerId, {
          bots: context.runtime.bots.list(),
          executionHostId
        })
        return { deleted: true }
      } catch (error) {
        mapProviderError(error)
      }
    }
  }),
  defineMethod({
    name: 'bots.providers.setCredential',
    permission: 'workspace',
    params: BotProviderSetCredential,
    handler: (params, context) => {
      ownerOnly(context, 'Only the owner can update provider credentials.')
      const { providers, credentials } = createHostBotProviderServices()
      const executionHostId = params.executionHostId ?? LOCAL_EXECUTION_HOST_ID
      const provider = providers.get(params.providerId)
      if (!provider) {
        throw new InvalidArgumentError(
          `[missing_provider_config] Provider "${params.providerId}" not found.`
        )
      }
      try {
        credentials.save({
          providerId: provider.id,
          credentialRef: provider.credentialRef,
          executionHostId,
          apiKey: params.apiKey
        })
        return { provider: providers.toPublicView(provider, executionHostId) }
      } catch (error) {
        mapProviderError(error)
      }
    }
  }),
  defineMethod({
    name: 'bots.providers.deleteCredential',
    permission: 'workspace',
    params: BotProviderDeleteCredential,
    handler: (params, context) => {
      ownerOnly(context, 'Only the owner can delete provider credentials.')
      const { providers, credentials } = createHostBotProviderServices()
      const executionHostId = params.executionHostId ?? LOCAL_EXECUTION_HOST_ID
      const provider = providers.get(params.providerId)
      if (!provider) {
        throw new InvalidArgumentError(
          `[missing_provider_config] Provider "${params.providerId}" not found.`
        )
      }
      credentials.delete({
        credentialRef: provider.credentialRef,
        executionHostId
      })
      return { provider: providers.toPublicView(provider, executionHostId) }
    }
  }),
  defineMethod({
    name: 'bots.providers.testConnection',
    permission: 'workspace',
    params: BotProviderTestConnection,
    handler: async (params, context) => {
      ownerOnly(context, 'Only the owner can test bot provider connections.')
      const { providers, credentials } = createHostBotProviderServices()
      const executionHostId = params.executionHostId ?? LOCAL_EXECUTION_HOST_ID
      return testBotProviderConnection({
        providerId: params.providerId,
        modelOverride: params.modelOverride,
        executionHostId,
        providers,
        credentials
      })
    }
  })
] as const
