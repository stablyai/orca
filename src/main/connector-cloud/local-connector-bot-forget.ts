import { stat } from 'node:fs/promises'
import { finishWeComRemoval, stageWeComRemoval } from '../wecom/wecom-deletion-marker'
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
  // Leave profiles that never configured WeCom untouched. Only ENOENT proves absence.
  if (!bot.wecomBots?.length && !hosts.wecomHost && !lifecycle?.currentService?.()) {
    try {
      await stat(store.path)
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return undefined
      }
    }
  }
  // A downgrade can drop the catalog card while the encrypted registration survives.
  // Record intent without opening the credential file or waiting for its mutation queue.
  await stageWeComRemoval(store.path, bot.id)
  return async () => {
    try {
      const active = hosts.wecomHost ?? lifecycle?.currentService?.()
      await (active ? active.forgetBot(bot.id) : store.deleteBotsForBot(bot.id))
      await finishWeComRemoval(store.path, bot.id)
    } catch {
      console.warn('[wecom] retrying pending credential removal at next startup')
    }
  }
}
