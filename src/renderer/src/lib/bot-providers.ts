import { callBotRpc, type BotOnHost } from './bot-hosts'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseRoutableExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type {
  BotProviderAdapter,
  BotProviderProtocol,
  ProviderConfigPublicView
} from '../../../shared/bots/bot-provider-types'
import type { BotProviderErrorCode } from '../../../shared/bots/bot-provider-errors'

/** Paired servers receive RPCs directly via callBotRpc, where their own local execution host ID is 'local'. */
function providerRpcExecutionHostId(bot: BotOnHost): ExecutionHostId {
  const parsed = parseRoutableExecutionHostId(bot.hostId)
  return parsed?.kind === 'local' || parsed?.kind === 'runtime'
    ? LOCAL_EXECUTION_HOST_ID
    : bot.hostId
}

export type BotProviderConnectionTestOutcome =
  | {
      ok: true
      providerId: string
      baseUrl: string
      model: string
      statusCode: number
      requestId: string | null
      billingDisclaimer: string
    }
  | {
      ok: false
      providerId: string
      code: BotProviderErrorCode
      message: string
      statusCode?: number
      requestId: string | null
      retryable: boolean
    }

export async function listBotProviders(bot: BotOnHost): Promise<ProviderConfigPublicView[]> {
  const result = await callBotRpc<{ providers: ProviderConfigPublicView[] }>(
    bot,
    'bots.providers.list',
    { executionHostId: providerRpcExecutionHostId(bot) }
  )
  return result.providers
}

export async function createBotProvider(
  bot: BotOnHost,
  input: {
    displayName: string
    adapter: BotProviderAdapter
    protocol: BotProviderProtocol
    baseUrl?: string
    defaultModel?: string
    apiKey?: string
  }
): Promise<ProviderConfigPublicView> {
  const result = await callBotRpc<{ provider: ProviderConfigPublicView }>(
    bot,
    'bots.providers.create',
    {
      ...input,
      executionHostId: providerRpcExecutionHostId(bot)
    }
  )
  return result.provider
}

export async function updateBotProvider(
  bot: BotOnHost,
  input: {
    providerId: string
    displayName?: string
    baseUrl?: string | null
    defaultModel?: string | null
  }
): Promise<ProviderConfigPublicView> {
  const result = await callBotRpc<{ provider: ProviderConfigPublicView }>(
    bot,
    'bots.providers.update',
    {
      ...input,
      executionHostId: providerRpcExecutionHostId(bot)
    }
  )
  return result.provider
}

export async function deleteBotProvider(bot: BotOnHost, providerId: string): Promise<void> {
  await callBotRpc<{ deleted: boolean }>(bot, 'bots.providers.delete', {
    providerId,
    executionHostId: providerRpcExecutionHostId(bot)
  })
}

export async function setBotProviderCredential(
  bot: BotOnHost,
  providerId: string,
  apiKey: string
): Promise<ProviderConfigPublicView> {
  const result = await callBotRpc<{ provider: ProviderConfigPublicView }>(
    bot,
    'bots.providers.setCredential',
    {
      providerId,
      apiKey,
      executionHostId: providerRpcExecutionHostId(bot)
    }
  )
  return result.provider
}

export async function deleteBotProviderCredential(
  bot: BotOnHost,
  providerId: string
): Promise<ProviderConfigPublicView> {
  const result = await callBotRpc<{ provider: ProviderConfigPublicView }>(
    bot,
    'bots.providers.deleteCredential',
    {
      providerId,
      executionHostId: providerRpcExecutionHostId(bot)
    }
  )
  return result.provider
}

export async function testBotProvider(
  bot: BotOnHost,
  input: { providerId: string; modelOverride?: string }
): Promise<BotProviderConnectionTestOutcome> {
  return callBotRpc<BotProviderConnectionTestOutcome>(bot, 'bots.providers.testConnection', {
    providerId: input.providerId,
    ...(input.modelOverride ? { modelOverride: input.modelOverride } : {}),
    executionHostId: providerRpcExecutionHostId(bot)
  })
}
