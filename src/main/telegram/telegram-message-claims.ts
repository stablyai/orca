// Which Telegram messages a bot has already taken, saved so a message Telegram repeats is not handled again.
import { withoutAlbumItems } from './telegram-albums'
import type { TelegramMessage, TelegramUpdate } from './telegram-api-types'
import type { TelegramStateStore } from './telegram-state-store'

const claimKey = (msg: TelegramMessage): string => `m:${msg.chat.id}:${msg.message_id}`
const claimKeys = (msg: TelegramMessage): string[] => (msg.album ?? [msg]).map(claimKey)

/** Takes the message and every item of its album; false when it was taken before. */
export async function claimTelegramMessage(
  store: TelegramStateStore,
  telegramBotId: string,
  msg: TelegramMessage,
  now: number
): Promise<boolean> {
  const claimed = await Promise.all(
    claimKeys(msg).map((key) => store.claimMessage(telegramBotId, key, now))
  )
  return claimed.includes(true)
}

/** Undoes this update's claims after its handler failed, so the poller's retry is not ignored. */
export function releaseTelegramUpdate(
  store: TelegramStateStore,
  telegramBotId: string,
  update: TelegramUpdate
): Promise<void> {
  const keys = [`u:${update.update_id}`, ...(update.message ? claimKeys(update.message) : [])]
  return store.releaseMessages(telegramBotId, keys)
}

/** After a restart Telegram repeats an album's answered items beside its late ones: only the late ones, or null. */
export async function unclaimedTelegramUpdate(
  store: TelegramStateStore,
  telegramBotId: string,
  update: TelegramUpdate
): Promise<TelegramUpdate | null> {
  await store.load()
  return withoutAlbumItems(update, (item) => store.hasClaimed(telegramBotId, claimKey(item)))
}
