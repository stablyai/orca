// A Telegram bot's sign-in and what is known of its chats, on the way to the computer its bot moved to.
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { TelegramBotCredentialSchema } from './telegram-credential-store'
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

/** One that is connected here already stays as it is. Returns those that the bot has here now. */
export async function keepTelegramBots(
  host: TelegramHostService,
  updateBot: UpdateBotFn,
  sent: readonly TelegramBotOnMove[]
): Promise<string[]> {
  const kept: string[] = []
  for (const { credential, state } of sent) {
    const { telegramBotId, botId } = credential
    const here = await host.credentialStore.getBot(telegramBotId)
    if (!here && state) {
      await host.stateStore.restoreBot(telegramBotId, state)
    }
    const isIts = !here || here.botId === botId
    // Null: the bot has no room for it.
    if (isIts && (await commitTelegramLink(host, updateBot, here ?? credential, undefined))) {
      kept.push(telegramBotId)
    }
  }
  return kept
}

export async function forgetMovedTelegramBots(
  host: TelegramHostService,
  botId: string,
  kept: readonly string[]
): Promise<void> {
  for (const { telegramBotId } of await host.credentialStore.getBotsForBot(botId)) {
    if (kept.includes(telegramBotId)) {
      await host.detachBot(telegramBotId)
    }
  }
}
