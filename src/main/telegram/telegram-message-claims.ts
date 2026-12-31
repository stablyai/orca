// Which Telegram messages a bot has already taken, saved so a message Telegram repeats is not handled again.
import { withoutAnsweredItems } from './telegram-albums'
import type { TelegramMessage, TelegramUpdate } from './telegram-api-types'
import type { TelegramStateStore } from './telegram-state-store'

const updateKey = (updateId: number): string => `u:${updateId}`
const messageKey = (msg: TelegramMessage): string => `m:${msg.chat.id}:${msg.message_id}`

/** False when the update was taken before. */
export const claimTelegramUpdate = (
  store: TelegramStateStore,
  telegramBotId: string,
  update: TelegramUpdate,
  now?: number
): Promise<boolean> =>
  // A premature claim could hide a tap after a crash. Its delivery receipt handles replays.
  update.callback_query?.data?.startsWith('p:c~')
    ? Promise.resolve(true)
    : store.claimMessage(telegramBotId, updateKey(update.update_id), now)

/** False when the message was taken before. */
export const claimTelegramMessage = (
  store: TelegramStateStore,
  telegramBotId: string,
  msg: TelegramMessage,
  now: number
): Promise<boolean> => store.claimMessage(telegramBotId, messageKey(msg), now)

/** Undoes this update's claims after its handler failed, so the poller's retry is not ignored. */
export function releaseTelegramUpdate(
  store: TelegramStateStore,
  telegramBotId: string,
  update: TelegramUpdate
): Promise<void> {
  const keys = [
    updateKey(update.update_id),
    ...(update.message ? [messageKey(update.message)] : [])
  ]
  return store.releaseMessages(telegramBotId, keys)
}

/** After a restart Telegram repeats an album's answered items beside its late ones: only the late ones, or null. */
export async function unclaimedTelegramUpdate(
  store: TelegramStateStore,
  telegramBotId: string,
  update: TelegramUpdate
): Promise<TelegramUpdate | null> {
  await store.load()
  return withoutAnsweredItems(update, (id) => store.hasClaimed(telegramBotId, updateKey(id)))
}
