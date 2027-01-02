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
  botId: string
): Promise<TelegramBotOnMove[]> {
  const credentials = await host.credentialStore.getBotsForBot(botId)
  return Promise.all(
    credentials.map(async (credential) => {
      // A message that is still being handled moves the place, and one place is read by one computer.
      await host.poller.stopBot(credential.telegramBotId)
      return { credential, state: host.stateStore.copyBot(credential.telegramBotId) }
    })
  )
}

/** One that is connected here already stays as it is. */
export async function keepTelegramBots(
  host: TelegramHostService,
  updateBot: UpdateBotFn,
  sent: readonly TelegramBotOnMove[]
): Promise<void> {
  for (const { credential, state } of sent) {
    const { telegramBotId, botId } = credential
    const here = await host.credentialStore.getBot(telegramBotId)
    if (!here && state) {
      await host.stateStore.restoreBot(telegramBotId, state)
    }
    if (!here || here.botId === botId) {
      await commitTelegramLink(host, updateBot, here ?? credential, undefined)
    }
  }
}

export async function forgetMovedTelegramBots(
  host: TelegramHostService,
  botId: string
): Promise<void> {
  for (const { telegramBotId } of await host.credentialStore.getBotsForBot(botId)) {
    await host.detachBot(telegramBotId)
  }
}
