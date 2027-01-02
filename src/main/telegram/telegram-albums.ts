// Telegram sends each album item as its own update; this folds them back into one message.
import type { TelegramMessage, TelegramMessageEntity, TelegramUpdate } from './telegram-api-types'

/**
 * Rests on Telegram's server: asked again from the same offset within 500 ms, it returns one update
 * however many wait. Any shorter and an album looks whole after its first item, and the rest are split off.
 */
export const ALBUM_POLL_MS = 600

/** How many items each album still arriving had; one more poll without a new item makes it whole. */
export type TelegramAlbumWaits = Map<string, number>

const albumKey = (msg: TelegramMessage | undefined): string | null =>
  msg?.media_group_id ? `${msg.chat.id}:${msg.media_group_id}` : null

/** The album as one update, under its last item's update ID. */
function foldAlbum(items: TelegramUpdate[]): TelegramUpdate {
  const album = items.flatMap((u) => u.message ?? [])
  const captions: string[] = []
  const captionEntities: TelegramMessageEntity[] = []
  let joinedOffset = 0
  for (const { caption = '', caption_entities: entities } of album) {
    const trimmed = caption.trim()
    if (!trimmed) {
      continue
    }
    captions.push(trimmed)
    if (entities?.length) {
      const captionStart = caption.length - caption.trimStart().length
      const captionEnd = captionStart + trimmed.length
      for (const entity of entities) {
        const start = Math.max(entity.offset, captionStart)
        const end = Math.min(entity.offset + entity.length, captionEnd)
        if (start < end) {
          captionEntities.push({
            ...entity,
            offset: joinedOffset + start - captionStart,
            length: end - start
          })
        }
      }
    }
    joinedOffset += trimmed.length + 1
  }
  const reply = album.find((m) => m.reply_to_message)?.reply_to_message
  return {
    ...items.at(-1)!,
    message: {
      ...album[0]!,
      ...(captions.length > 0
        ? { caption: captions.join('\n'), caption_entities: captionEntities }
        : {}),
      ...(reply ? { reply_to_message: reply } : {}),
      album
    },
    albumUpdates: items
  }
}

/** The update without the album items already answered; null when that leaves none. */
export function withoutAnsweredItems(
  update: TelegramUpdate,
  isAnswered: (updateId: number) => boolean
): TelegramUpdate | null {
  const items = update.albumUpdates ?? []
  // An album is answered under its last item's update ID, so that ID covers every item before it.
  const answered = items.findLastIndex((u) => isAnswered(u.update_id)) + 1
  if (answered === 0) {
    return update
  }
  return answered < items.length ? foldAlbum(items.slice(answered)) : null
}

/**
 * Puts each album at its first item's place, under its last item's update ID. Albums still arriving, and
 * later messages in their chat, are left out. `open` lists the update IDs of each album or left-out
 * message: the saved offset must not pass them until that update is handled.
 */
export function foldTelegramAlbums(
  updates: readonly TelegramUpdate[],
  before: TelegramAlbumWaits
): { ready: TelegramUpdate[]; open: Map<number, number[]>; waits: TelegramAlbumWaits } {
  const items = new Map<string, TelegramUpdate[]>()
  for (const update of updates) {
    const key = albumKey(update.message)
    if (key) {
      items.set(key, [...(items.get(key) ?? []), update])
    }
  }
  const ready: TelegramUpdate[] = []
  const open = new Map<number, number[]>()
  const waits: TelegramAlbumWaits = new Map()
  const waitingChats = new Set<number>()
  for (const update of updates) {
    const key = albumKey(update.message)
    const album = key ? items.get(key)! : [update]
    if (album[0] !== update) {
      continue
    }
    const chatId = update.message?.chat.id
    if (key && chatId !== undefined && before.get(key) !== album.length) {
      waits.set(key, album.length)
      waitingChats.add(chatId)
    }
    const held = chatId !== undefined && waitingChats.has(chatId)
    if (key || held) {
      open.set(
        album.at(-1)!.update_id,
        album.map((u) => u.update_id)
      )
    }
    if (!held) {
      ready.push(key ? foldAlbum(album) : update)
    }
  }
  return { ready, open, waits }
}
