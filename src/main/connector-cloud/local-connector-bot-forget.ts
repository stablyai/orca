import type { Bot } from '../../shared/bot-types'
// A deleted bot takes every local connector's connection, credentials and dedupe state with it.
import type { LarkHostService } from '../lark/lark-host-install'
import type { InstalledTelegramHost, TelegramHostService } from '../telegram/telegram-host-install'
import { WeComCredentialStore } from '../wecom/wecom-credential-store'
import type { InstalledWeComHost, WeComHostService } from '../wecom/wecom-host-install'

/** The hosts a runtime may have started; each is lazy, and absent until something configured it. */
export type LocalConnectorHosts = {
  telegramHost: TelegramHostService | null
  telegramHostLifecycle: Omit<InstalledTelegramHost, 'stop'> | null
  larkHost: LarkHostService | null
  wecomHost: WeComHostService | null
  wecomHostLifecycle: Omit<InstalledWeComHost, 'stop'> | null
}

/** Fire-and-forget: a deletion must not wait on a socket closing or a file being rewritten. */
export function forgetLocalConnectorBots(hosts: LocalConnectorHosts, botId: string): void {
  void (
    hosts.telegramHost
      ? hosts.telegramHost.forgetBot(botId)
      : hosts.telegramHostLifecycle?.startIfConfigured().then((host) => host?.forgetBot(botId))
  )?.catch(() => undefined)
  void hosts.larkHost?.forgetBot(botId).catch(() => undefined)
}

// The catalog must retain the bot for retry until its encrypted connection and queue are gone.
export async function removeWeComBindings(
  hosts: LocalConnectorHosts,
  bot: Pick<Bot, 'id' | 'wecomBots'>
): Promise<void> {
  const lifecycle = hosts.wecomHostLifecycle
  try {
    if (hosts.wecomHost) {
      await hosts.wecomHost.forgetBot(bot.id)
    } else if (lifecycle) {
      await new WeComCredentialStore(lifecycle.credentialFilePath()).deleteBotsForBot(bot.id)
    } else if (bot.wecomBots?.length) {
      throw new Error('wecom_host_unavailable')
    }
  } catch (error) {
    if (bot.wecomBots?.length) {
      throw error
    }
    console.warn('[wecom] could not check for legacy credentials on an unlinked bot')
  }
}
