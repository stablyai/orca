import { stageUnreadableRemoval } from '../wecom/wecom-deletion-marker'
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

// Only finish after the catalog removal is durable. Failed folder deletion leaves all jobs intact.
export async function prepareWeComRemoval(
  hosts: LocalConnectorHosts,
  bot: Pick<Bot, 'id' | 'wecomBots'>
): Promise<(() => Promise<void>) | undefined> {
  const lifecycle = hosts.wecomHostLifecycle
  const store =
    hosts.wecomHost?.credentialStore ??
    (lifecycle ? new WeComCredentialStore(lifecycle.credentialFilePath()) : null)
  if (!store) {
    if (bot.wecomBots?.length) {
      throw new Error('wecom_host_unavailable')
    }
    return undefined
  }
  try {
    await store.stageRemoval(bot.id)
  } catch {
    if (bot.wecomBots?.length) {
      await stageUnreadableRemoval(store.path, bot.id)
    }
    console.warn('[wecom] credential file unavailable; deferring cleanup of deleted bot')
  }
  return async () => {
    try {
      const active = hosts.wecomHost ?? lifecycle?.currentService?.()
      await (active ? active.forgetBot(bot.id) : store.deleteBotsForBot(bot.id))
    } catch {
      console.warn('[wecom] retrying pending credential removal at next startup')
    }
  }
}
