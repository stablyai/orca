// A Telegram bot's sign-in and what is known of its chats, on the way to the computer its bot moved to.
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { botTelegramBots, type Bot } from '#shared/bot-types'
import { TelegramBotCredentialSchema, TelegramCredentialStore } from './telegram-credential-store'
import type { InstalledTelegramHost } from './telegram-host-install'
import type { TelegramHostService } from './telegram-host-service'
import { commitTelegramLink } from './telegram-link-record'
import type { UpdateBotFn } from './telegram-setup-service'

/** `state`: where it is in Telegram's messages, and its conversations there. */
export const TelegramBotOnMove = lazyZodSchema(() =>
  z.object({ credential: TelegramBotCredentialSchema, state: z.string().optional() })
)
export type TelegramBotOnMove = z.infer<typeof TelegramBotOnMove>

export async function telegramBotsToMove(
  host: TelegramHostService,
  botId: string,
  isBrief: boolean
): Promise<TelegramBotOnMove[]> {
  const credentials = await host.credentialStore.getBotsForBot(botId)
  return Promise.all(
    credentials.map(async (credential) => {
      // A message that is still being handled moves the place, and one place is read by one computer.
      await host.poller.stopBot(credential.telegramBotId)
      return { credential, state: host.stateStore.copyBot(credential.telegramBotId, isBrief) }
    })
  )
}

/** One that the bot, or another one, is connected to here already stays as it is. Any other copy here is an
 *  older one of this bot. Returns those that the bot has here now. */
export async function keepTelegramBots(
  host: TelegramHostService,
  updateBot: UpdateBotFn,
  bot: Bot,
  sent: readonly TelegramBotOnMove[]
): Promise<string[]> {
  const kept: string[] = []
  for (const { credential, state } of sent) {
    const { telegramBotId, botId } = credential
    const here = await host.credentialStore.getBot(telegramBotId)
    const isLinked =
      here !== null && botTelegramBots(bot).some((link) => link.telegramBotId === telegramBotId)
    if (here && here.botId !== botId) {
      continue
    }
    if (!isLinked && state) {
      await host.stateStore.restoreBot(telegramBotId, state)
    }
    // Null: the bot has no room for it.
    if (isLinked || (await commitTelegramLink(host, updateBot, credential, undefined))) {
      kept.push(telegramBotId)
    }
  }
  return kept
}

/** Also while Telegram is off: what the new computer has must not come back here. */
export async function forgetMovedTelegramBots(
  lifecycle: Pick<InstalledTelegramHost, 'startIfConfigured' | 'credentialFilePath'>,
  botId: string,
  kept: readonly string[]
): Promise<void> {
  const host = await lifecycle.startIfConfigured()
  const store = host?.credentialStore ?? new TelegramCredentialStore(lifecycle.credentialFilePath())
  for (const { telegramBotId } of await store.getBotsForBot(botId)) {
    if (kept.includes(telegramBotId)) {
      await (host?.detachBot(telegramBotId) ?? store.deleteBot(telegramBotId))
    }
  }
}
