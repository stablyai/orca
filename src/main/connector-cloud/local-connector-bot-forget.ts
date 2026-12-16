// A deleted bot takes every local connector's connection, credentials and dedupe state with it.
import type { LarkHostService } from '../lark/lark-host-install'
import type { InstalledTelegramHost, TelegramHostService } from '../telegram/telegram-host-install'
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
  void (
    hosts.wecomHost
      ? hosts.wecomHost.forgetBot(botId)
      : hosts.wecomHostLifecycle?.startIfConfigured().then((host) => host?.forgetBot(botId))
  )?.catch(() => undefined)
}
