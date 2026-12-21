// Telegram sends each album item as its own update; this folds them back into one message.
import type { TelegramMessage, TelegramUpdate } from './telegram-api-types'

export const ALBUM_POLL_MS = 200
/** Polls in a row without a new item before an album counts as whole. */
const ALBUM_QUIET_POLLS = 4

/** How many items each album had, and for how many polls that has not changed. */
export type TelegramAlbumWaits = Map<string, { count: number; quiet: number }>

const albumKey = (msg: TelegramMessage | undefined): string | null =>
  msg?.media_group_id ? `${msg.chat.id}:${msg.media_group_id}` : null

function foldAlbum(items: TelegramMessage[]): TelegramMessage {
  const album = [...items].sort((a, b) => a.message_id - b.message_id)
  const captions = album.flatMap((m) => m.caption?.trim() || [])
  const reply = album.find((m) => m.reply_to_message)?.reply_to_message
  return {
    ...album[0]!,
    ...(captions.length > 0 ? { caption: captions.join('\n') } : {}),
    ...(reply ? { reply_to_message: reply } : {}),
    album
  }
}

/**
 * Puts each album at its last item's place, under that item's update ID. Albums still arriving, and
 * later messages in their chat, are left out. `firstIds` maps an album's or left-out message's update
 * ID to its first one: the saved offset must not pass it until that update is handled.
 */
export function foldTelegramAlbums(
  updates: readonly TelegramUpdate[],
  before: TelegramAlbumWaits
): { ready: TelegramUpdate[]; firstIds: Map<number, number>; waits: TelegramAlbumWaits } {
  const items = new Map<string, TelegramUpdate[]>()
  for (const update of updates) {
    const key = albumKey(update.message)
    if (key) {
      items.set(key, [...(items.get(key) ?? []), update])
    }
  }
  const ready: TelegramUpdate[] = []
  const firstIds = new Map<number, number>()
  const waits: TelegramAlbumWaits = new Map()
  const waitingChats = new Set<number>()
  for (const update of updates) {
    const key = albumKey(update.message)
    const album = key ? items.get(key)! : [update]
    if (album.at(-1) !== update) {
      continue
    }
    const chatId = update.message?.chat.id
    if (key && chatId !== undefined) {
      const last = before.get(key)
      const quiet = last?.count === album.length ? last.quiet + 1 : 0
      waits.set(key, { count: album.length, quiet })
      if (quiet < ALBUM_QUIET_POLLS) {
        waitingChats.add(chatId)
      }
    }
    const held = chatId !== undefined && waitingChats.has(chatId)
    if (key || held) {
      firstIds.set(update.update_id, album[0]!.update_id)
    }
    if (!held) {
      ready.push(
        key ? { ...update, message: foldAlbum(album.flatMap((u) => u.message ?? [])) } : update
      )
    }
  }
  return { ready, firstIds, waits }
}
