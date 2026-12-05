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
import {
  LOCAL_EXECUTION_HOST_ID,
  parseRoutableExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { testBotProviderConnection } from '../../../bots/bot-provider-connection-test'
import { createHostBotProviderServices } from '../../../bots/bot-provider-store'
import { defineMethod, InvalidArgumentError, notShared } from '../core'
import { ownerOnly } from './bots-caller-gates'

function mapProviderError(error: unknown): never {
  if (isBotProviderError(error)) {
    throw new InvalidArgumentError(`[${error.code}] ${error.message}`)
  }
  throw error
}

/** Maps client-side paired-server routing IDs (runtime:*) to this host's canonical 'local' ID. */
function resolveProviderExecutionHostId(executionHostId?: string): string {
  if (!executionHostId) {
    return LOCAL_EXECUTION_HOST_ID
  }
  const parsed = parseRoutableExecutionHostId(executionHostId)
  return parsed?.kind === 'runtime' ? LOCAL_EXECUTION_HOST_ID : executionHostId
}

export const BOT_PROVIDER_METHODS = [
  defineMethod({
    name: 'bots.providers.list',
    ...notShared('workspace'),
    params: BotProvidersList,
    handler: async (params, context) => {
      const { providers } = createHostBotProviderServices()
      return {
        providers: await providers.listPublic(
          resolveProviderExecutionHostId(params.executionHostId),
          context.runtime.bots.list()
        )
      }
    }
  }),
  defineMethod({
    name: 'bots.providers.create',
    ...notShared('workspace'),
    params: BotProviderCreate,
    handler: async (params, context) => {
      ownerOnly(context, 'Only the owner can create bot providers.')
      const { providers, credentials } = createHostBotProviderServices()
      const executionHostId = resolveProviderExecutionHostId(params.executionHostId)
      try {
        const created = await providers.create({
          displayName: params.displayName,
          adapter: params.adapter,
          protocol: params.protocol,
          baseUrl: params.baseUrl,
          defaultModel: params.defaultModel
        })
        if (params.apiKey?.trim()) {
          try {
            await credentials.save({
              providerId: created.id,
              credentialRef: created.credentialRef,
              executionHostId,
              apiKey: params.apiKey
            })
          } catch (credError) {
            await providers.delete(created.id, { executionHostId })
            throw credError
          }
        }
        return {
          provider: await providers.toPublicView(
            created,
            executionHostId,
            context.runtime.bots.list()
          )
        }
      } catch (error) {
        mapProviderError(error)
      }
    }
  }),
  defineMethod({
    name: 'bots.providers.update',
    ...notShared('workspace'),
    params: BotProviderUpdate,
    handler: async (params, context) => {
      ownerOnly(context, 'Only the owner can update bot providers.')
      const { providers } = createHostBotProviderServices()
      const executionHostId = resolveProviderExecutionHostId(params.executionHostId)
      try {
        const updated = await providers.update(params.providerId, {
          displayName: params.displayName,
          baseUrl: params.baseUrl,
          defaultModel: params.defaultModel
        })
        return {
          provider: await providers.toPublicView(
            updated,
            executionHostId,
            context.runtime.bots.list()
          )
        }
      } catch (error) {
        mapProviderError(error)
      }
    }
  }),
  defineMethod({
    name: 'bots.providers.delete',
    ...notShared('workspace'),
    params: BotProviderDelete,
    handler: async (params, context) => {
      ownerOnly(context, 'Only the owner can delete bot providers.')
      const { providers } = createHostBotProviderServices()
      const executionHostId = resolveProviderExecutionHostId(params.executionHostId)
      try {
        await providers.delete(params.providerId, {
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
    ...notShared('workspace'),
    params: BotProviderSetCredential,
    handler: async (params, context) => {
      ownerOnly(context, 'Only the owner can update provider credentials.')
      const { providers, credentials } = createHostBotProviderServices()
      const executionHostId = resolveProviderExecutionHostId(params.executionHostId)
      const provider = await providers.get(params.providerId)
      if (!provider) {
        throw new InvalidArgumentError(
          `[missing_provider_config] Provider "${params.providerId}" not found.`
        )
      }
      try {
        await credentials.save({
          providerId: provider.id,
          credentialRef: provider.credentialRef,
          executionHostId,
          apiKey: params.apiKey
        })
        const updated = await providers.bumpConfigVersion(provider.id)
        return {
          provider: await providers.toPublicView(
            updated,
            executionHostId,
            context.runtime.bots.list()
          )
        }
      } catch (error) {
        mapProviderError(error)
      }
    }
  }),
  defineMethod({
    name: 'bots.providers.deleteCredential',
    ...notShared('workspace'),
    params: BotProviderDeleteCredential,
    handler: async (params, context) => {
      ownerOnly(context, 'Only the owner can delete provider credentials.')
      const { providers, credentials } = createHostBotProviderServices()
      const executionHostId = resolveProviderExecutionHostId(params.executionHostId)
      const provider = await providers.get(params.providerId)
      if (!provider) {
        throw new InvalidArgumentError(
          `[missing_provider_config] Provider "${params.providerId}" not found.`
        )
      }
      try {
        await credentials.delete({
          credentialRef: provider.credentialRef,
          executionHostId
        })
        const updated = await providers.bumpConfigVersion(provider.id)
        return {
          provider: await providers.toPublicView(
            updated,
            executionHostId,
            context.runtime.bots.list()
          )
        }
      } catch (error) {
        mapProviderError(error)
      }
    }
  }),
  defineMethod({
    name: 'bots.providers.testConnection',
    ...notShared('workspace'),
    params: BotProviderTestConnection,
    handler: async (params, context) => {
      ownerOnly(context, 'Only the owner can test bot provider connections.')
      const { providers, credentials } = createHostBotProviderServices()
      const executionHostId = resolveProviderExecutionHostId(params.executionHostId)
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
