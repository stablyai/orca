import { callBotRpc, type BotOnHost } from './bot-hosts'
import type {
  BotProviderAdapter,
  BotProviderProtocol,
  ProviderConfigPublicView
} from '../../../shared/bots/bot-provider-types'
import type { BotProviderErrorCode } from '../../../shared/bots/bot-provider-errors'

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
    { executionHostId: bot.hostId }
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
      executionHostId: bot.hostId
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
      executionHostId: bot.hostId
    }
  )
  return result.provider
}

export async function deleteBotProvider(bot: BotOnHost, providerId: string): Promise<void> {
  await callBotRpc<{ deleted: boolean }>(bot, 'bots.providers.delete', {
    providerId,
    executionHostId: bot.hostId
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
      executionHostId: bot.hostId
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
      executionHostId: bot.hostId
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
    executionHostId: bot.hostId
  })
}
