// The model and options a bot's new conversation starts on.
import type { Bot } from '../../shared/bot-types'
import { botLaunchSeedOptions } from '../../shared/bots/bot-launch'
import { BotProviderError } from '../../shared/bots/bot-provider-errors'
import { normalizeBotExecutionConfig } from '../../shared/bots/bot-provider-types'
import { explicitStructuredLaunchSeedOptions } from '../../shared/native-chat/input/session-options/native-chat-session-option-defaults'
import { createHostBotProviderServices } from './bot-provider-store'

type LaunchSettings = Parameters<typeof explicitStructuredLaunchSeedOptions>[0]

/**
 * The bot's own launch comes first. In independent provider mode, model precedence is
 * bot.execution.modelOverride -> bot.launch.model -> providerDefaultModel.
 * Background work never reads the model remembered from the owner's last chat pick.
 */
export function botStartOptions(
  settings: () => LaunchSettings,
  bot: Pick<Bot, 'agent' | 'launch' | 'execution'>,
  background: boolean,
  providerOptions?: { providerDefaultModel?: string | null }
): Record<string, string> {
  const own = botLaunchSeedOptions(bot.launch)
  const execution = normalizeBotExecutionConfig(bot.execution)
  if (execution.authMode === 'provider') {
    const providerDefaultModel = providerOptions?.providerDefaultModel ?? null
    const providerModel = execution.modelOverride ?? providerDefaultModel ?? undefined
    const { model: _hostModel, ...restOwn } = own ?? {}
    return {
      ...restOwn,
      ...(providerModel ? { model: providerModel } : {})
    }
  }
  if (!background || own?.model) {
    return own ?? {}
  }
  return {
    ...explicitStructuredLaunchSeedOptions(settings(), bot.agent),
    ...own
  }
}

/** Async wrapper that resolves a provider's default model off the event loop before computing start options. */
export async function resolveBotStartOptions(
  settings: () => LaunchSettings,
  bot: Pick<Bot, 'agent' | 'launch' | 'execution'> & Partial<Pick<Bot, 'name' | 'hostId'>>,
  background: boolean
): Promise<Record<string, string>> {
  const execution = normalizeBotExecutionConfig(bot.execution)
  if (execution.authMode === 'provider_invalid') {
    throw new BotProviderError(
      'missing_provider_config',
      `Bot "${bot.name ?? 'bot'}" has an invalid provider configuration and must be repaired in Bot Settings before running${execution.reason ? ` (${execution.reason})` : ''}.`,
      { executionHostId: bot.hostId }
    )
  }
  if (execution.authMode === 'provider_binding_required') {
    throw new BotProviderError(
      'missing_provider_config',
      `Bot "${bot.name ?? 'imported bot'}" requires binding an independent API provider and credential on this execution device before running.`,
      { executionHostId: bot.hostId }
    )
  }
  const providerDefaultModel =
    execution.authMode === 'provider' && execution.providerId
      ? ((await createHostBotProviderServices().providers.get(execution.providerId))
          ?.defaultModel ?? null)
      : null
  return botStartOptions(settings, bot, background, { providerDefaultModel })
}
