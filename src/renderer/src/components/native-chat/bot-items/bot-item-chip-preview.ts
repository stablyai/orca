// A chat chip's live status: one read by uid, then re-read on the bot's item notices while mounted.
// The open Items tab's last read shows until it lands. No timer.
import { useEffect, useRef, useState } from 'react'
import type { BotRef } from '@/lib/bot-hosts'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import { botItemLastRead, showBotItem } from '@/components/bots/items/use-bot-items'
import type { BotItem } from '../../../../../shared/bots/bot-items'

const pendingReads = new Map<string, Promise<BotItem | null>>()

function readItem(bot: BotRef, uid: string): Promise<BotItem | null> {
  const key = `${bot.hostId}:${bot.id}:${uid}`
  const pending = pendingReads.get(key)
  if (pending) {
    return pending
  }
  const read = showBotItem(bot, uid, { newest: true })
    .then((page) => page.item)
    .catch((error: unknown) => {
      console.warn('[bots] items: reading a chip’s item failed', error)
      return null
    })
  pendingReads.set(key, read)
  void read.then(() => {
    if (pendingReads.get(key) === read) {
      pendingReads.delete(key)
    }
  })
  return read
}

type Fetched = { key: string; item: BotItem | null }

export function useBotItemChipPreview(bot: BotRef | null, uid: string): BotItem | null {
  const [fetched, setFetched] = useState<Fetched | null>(null)
  const latest = useRef(0)
  const known = bot ? botItemLastRead(bot, uid) : null
  const { hostId, id } = bot ?? { hostId: null, id: null }
  const key = id ? `${hostId}:${id}:${uid}` : ''
  useEffect(() => {
    if (!id || !hostId) {
      return
    }
    let live = true
    latest.current = 0
    const reread = (): void => {
      latest.current += 1
      const read = latest.current
      void readItem({ hostId, id }, uid).then((item) => {
        if (live && read === latest.current) {
          setFetched({ key, item })
        }
      })
    }
    reread()
    const stop = onBotsChanged(reread, hostId, { botId: id, kinds: ['items', 'workers'] })
    return () => {
      live = false
      stop()
    }
  }, [hostId, id, uid, key])
  return fetched?.key === key ? (fetched.item ?? known) : known
}
