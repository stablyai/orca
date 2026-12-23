import type { LarkHostService } from '../lark/lark-host-install'
import type { InstalledTelegramHost, TelegramHostService } from '../telegram/telegram-host-install'

type BotChatHosts = {
  telegramHost: TelegramHostService | null
  telegramHostLifecycle: Pick<InstalledTelegramHost, 'startIfConfigured'> | null
  larkHost: LarkHostService | null
}

/** Awaited by a bot delete, so it never reports success over a token still on disk. */
export async function removeBotChatCredentials(
  botId: string,
  { telegramHost, telegramHostLifecycle, larkHost }: BotChatHosts
): Promise<string | undefined> {
  const removals = await Promise.allSettled([
    telegramHost
      ? telegramHost.forgetBot(botId)
      : telegramHostLifecycle?.startIfConfigured().then((host) => host?.forgetBot(botId)),
    larkHost?.forgetBot(botId)
  ])
  const failures = removals.flatMap((removal, index) =>
    removal.status === 'rejected'
      ? [
          `its saved ${index === 0 ? 'Telegram' : 'Lark'} credential couldn’t be removed: ${removal.reason instanceof Error ? removal.reason.message : String(removal.reason)}`
        ]
      : []
  )
  return failures.length > 0 ? `The bot was deleted, but ${failures.join('; ')}` : undefined
}
