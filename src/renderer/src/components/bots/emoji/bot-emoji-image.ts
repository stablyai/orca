// A bot's custom emoji pictures, read from its host once per version: a version names its bytes.
import { useEffect, useState } from 'react'
import { BoundedMap } from '#shared/collections/bounded-map'
import type { BotCustomEmoji } from '#shared/bots/emoji/bot-custom-emoji'
import { botRefKey, callBotRpc, useStableBotRef, type BotRef } from '@/lib/bot-hosts'
import { useUploadGeneration } from '../avatars/bot-avatar-image'

const images = new BoundedMap<string, string>({
  maxEntries: 200,
  maxBytes: 8 * 1024 * 1024,
  sizeOf: (src) => src.length * 2
})
const pending = new Map<string, Promise<string | null>>()

function readImage(key: string, bot: BotRef, version: string): Promise<string | null> {
  const asked = pending.get(key)
  if (asked) {
    return asked
  }
  const read = callBotRpc(bot, 'bots.emoji.read', { botId: bot.id, version })
    .then((answer) => {
      const src = answer && `data:${answer.type};base64,${answer.image}`
      if (src) {
        images.set(key, src)
      }
      return src
    })
    // A host away or a file gone: the name stays as text, and a reconnect asks again.
    .catch(() => null)
    .finally(() => pending.delete(key))
  pending.set(key, read)
  return read
}

/** The picture as a data URL; null while it loads and when its host has none. */
export function useBotEmojiSrc(bot: BotRef, { version }: BotCustomEmoji): string | null {
  const ref = useStableBotRef(bot)
  const key = `${botRefKey(ref)}|${version}`
  const [loaded, setLoaded] = useState<{ key: string; src: string } | null>(null)
  const src = loaded?.key === key ? loaded.src : (images.peek(key) ?? null)
  const generation = useUploadGeneration(ref.hostId, src === null)
  useEffect(() => {
    if (src !== null || generation === null) {
      return
    }
    let live = true
    void readImage(key, ref, version).then((read) => {
      if (live && read) {
        setLoaded({ key, src: read })
      }
    })
    return () => {
      live = false
    }
  }, [key, ref, version, src, generation])
  return src
}
