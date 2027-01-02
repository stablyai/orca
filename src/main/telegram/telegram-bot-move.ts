// A Telegram bot's sign-in and what is known of its chats, on the way to the computer its bot moved to.
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import {
  BOT_MAX_CONNECTOR_WORKSPACES,
  botTelegramBots,
  type Bot,
  type BotTelegramLink
} from '#shared/bot-types'
import {
  TelegramBotCredentialSchema,
  TelegramCredentialStore,
  type TelegramBotCredential
} from './telegram-credential-store'
import type { InstalledTelegramHost } from './telegram-host-install'
import type { TelegramHostService } from './telegram-host-service'
import { inTelegramLinkTurns, telegramLinkOf } from './telegram-link-record'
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
  const ids = sent.map(({ credential }) => credential.telegramBotId)
  // All at once: another bot may connect to one of them while this waits for the one before.
  return inTelegramLinkTurns(ids, async () => {
    const kept: string[] = []
    const added: { link: BotTelegramLink; before: TelegramBotCredential | null }[] = []
    let named: string[] = []
    try {
      for (const { credential, state } of sent) {
        const { telegramBotId, botId } = credential
        const before = await host.credentialStore.getBot(telegramBotId)
        if (before && before.botId !== botId) {
          continue
        }
        if (before && botTelegramBots(bot).some((link) => link.telegramBotId === telegramBotId)) {
          kept.push(telegramBotId)
          continue
        }
        added.push({ link: telegramLinkOf(credential), before })
        await (state && host.stateStore.restoreBot(telegramBotId, state))
        await host.attachBot(credential)
      }
      if (added.length > 0) {
        // In one write: with only some of them, the people of the others would lose the bot.
        let fit: BotTelegramLink[] = []
        await updateBot(bot.id, (saved) => {
          const others = botTelegramBots(saved).filter(
            (each) => !added.some(({ link }) => link.telegramBotId === each.telegramBotId)
          )
          const room = Math.max(0, BOT_MAX_CONNECTOR_WORKSPACES - others.length)
          fit = added.slice(0, room).map(({ link }) => link)
          return fit.length > 0 ? { telegramBots: [...others, ...fit] } : {}
        })
        named = fit.map(({ telegramBotId }) => telegramBotId)
      }
    } finally {
      for (const { link, before } of added) {
        if (!named.includes(link.telegramBotId)) {
          const undone = before ? host.attachBot(before) : host.detachBot(link.telegramBotId)
          await undone.catch(() => undefined)
        }
      }
    }
    return [...kept, ...named]
  })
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
