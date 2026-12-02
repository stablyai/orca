// The model and options a bot's new conversation starts on.
import type { Bot } from '../../shared/bot-types'
import { botLaunchSeedOptions } from '../../shared/bots/bot-launch'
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
    const providerDefaultModel =
      providerOptions !== undefined
        ? providerOptions.providerDefaultModel
        : execution.providerId
          ? (createHostBotProviderServices().providers.get(execution.providerId)?.defaultModel ??
            null)
          : null
    const providerModel = execution.modelOverride ?? own?.model ?? providerDefaultModel ?? undefined
    return {
      ...own,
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
