// Forgets a deleted bot across the local connector hosts (Telegram, Lark, WeChat iLink).

type TelegramHostLike = { forgetBot(botId: string): Promise<unknown> }
type TelegramLifecycleLike = {
  startIfConfigured(): Promise<{ forgetBot(botId: string): Promise<unknown> } | null>
}
type WechatLifecycleLike = {
  startIfConfigured(): Promise<{ forgetBot(botId: string): Promise<unknown> } | null>
}
type HostLike = { forgetBot(botId: string): Promise<unknown> }

export type LocalConnectorHostsForgetting = {
  telegramHost?: TelegramHostLike | null
  telegramHostLifecycle?: TelegramLifecycleLike | null
  larkHost?: HostLike | null
  wechatHost?: HostLike | null
  wechatHostLifecycle?: WechatLifecycleLike | null
}

/** Each connector forgets the bot in its own way; a failing host never blocks the others. */
export function forgetLocalConnectorHosts(
  hosts: LocalConnectorHostsForgetting,
  botId: string
): void {
  void (
    hosts.telegramHost
      ? hosts.telegramHost.forgetBot(botId)
      : hosts.telegramHostLifecycle?.startIfConfigured().then((h) => h?.forgetBot(botId))
  )?.catch(() => undefined)
  void hosts.larkHost?.forgetBot(botId).catch(() => undefined)
  void (
    hosts.wechatHost
      ? hosts.wechatHost.forgetBot(botId)
      : hosts.wechatHostLifecycle?.startIfConfigured().then((h) => h?.forgetBot(botId))
  )?.catch(() => undefined)
}
