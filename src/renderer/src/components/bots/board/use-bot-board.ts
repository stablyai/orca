// Every reachable bot's items as one list, read and merged by the same hook a bot group's Items use, and
// the open item's bot.
import { useEffect, useEffectEvent, useMemo, useState } from 'react'
import { useBots, useBotsEnabled } from '@/lib/bot-catalog'
import { useLiveBotHostIds } from '@/lib/bot-host-views'
import { botRefKey } from '@/lib/bot-hosts'
import { useNow } from '@/lib/window-activity/use-now'
import type { Bot } from '#shared/bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { BotItem } from '#shared/bots/items/bot-items'
import { useBotGroupItems } from '../groups/use-bot-group-items'
import { useGroupItemOwnerCheck } from '../groups/bot-group-items-scope'
import { useBotItemsFilter } from '../items/list/use-bot-items-filter'
import { useBotItemWalk } from '../items/use-bot-item-walk'

// `group:` keeps each item's bot with the open item, as a group's list does.
const BOARD_KEY = 'group:bot-board'

/** The bots the board reads: a paired computer's only while connected (its kept read can't be paged), or
 *  while it holds the open item. Two pairings to one computer list the same bot twice: one is enough. */
function useBoardBots(heldKey: string | null): {
  members: readonly Bot[]
  unreachable: readonly Bot[]
} {
  const enabled = useBotsEnabled()
  const bots = useBots(enabled, 'roster')
  const live = useLiveBotHostIds(enabled)
  return useMemo(() => {
    const members = new Map<string, Bot>()
    for (const bot of bots) {
      const reachable = bot.hostId === LOCAL_EXECUTION_HOST_ID || live.includes(bot.hostId)
      const held = botRefKey(bot) === heldKey
      if (held || (reachable && !members.has(bot.id))) {
        members.set(bot.id, bot)
      }
    }
    return {
      members: [...members.values()],
      unreachable: bots.filter((bot) => !members.has(bot.id))
    }
  }, [bots, live, heldKey])
}

export function useBotBoard() {
  const now = useNow(60_000)
  const [heldKey, setHeldKey] = useState<string | null>(null)
  const { members, unreachable } = useBoardBots(heldKey)
  const [picked, setPicked] = useBotItemsFilter(BOARD_KEY)
  const filter = useMemo(() => {
    const botIds = picked.botIds?.filter((id) => members.some((bot) => bot.id === id)) ?? []
    return { ...picked, botIds: botIds.length > 0 ? botIds : null }
  }, [picked, members])
  const merged = useBotGroupItems(members, filter, now, undefined, picked.botIds)
  const walk = useBotItemWalk(merged.list, BOARD_KEY, { skipColdRestore: true })

  // An item moved to another bot while open: its old bot's list may still hold it.
  const [moved, setMoved] = useState<{ uid: string; from: string } | null>(null)
  const listedBot = walk.uid ? merged.botOfUid(walk.uid) : null
  const rowBot =
    listedBot && !(moved?.uid === walk.uid && moved.from === botRefKey(listedBot))
      ? listedBot
      : null
  const openBot =
    rowBot ??
    (walk.uid ? members.find((bot) => botRefKey(bot) === walk.ownerKey) : undefined) ??
    null
  const openBotKey = openBot ? botRefKey(openBot) : null
  if (openBotKey !== heldKey) {
    setHeldKey(openBotKey)
  }
  const { uid: openUid, setOwnerKey } = walk
  useEffect(() => {
    if (openUid && openBotKey) {
      setOwnerKey(openUid, openBotKey)
    }
  }, [openUid, openBotKey, setOwnerKey])
  const unowned = openUid !== null && openBot === null && merged.ready
  const closeUnowned = useEffectEvent(() => void walk.close({ automatic: true }))
  useEffect(() => {
    if (unowned) {
      closeUnowned()
    }
  }, [unowned])
  const checkOwner = useGroupItemOwnerCheck(openUid, openBot, false, (owner) => {
    const hostId = openBot?.hostId
    if (hostId) {
      setMoved({ uid: owner.uid, from: owner.replaced ?? '' })
      setOwnerKey(owner.uid, botRefKey({ hostId, id: owner.botId }))
    }
  })

  return {
    now,
    members,
    unreachable,
    merged,
    walk,
    openBot,
    checkOwner,
    botIds: filter.botIds,
    setBotIds: (botIds: readonly string[]) =>
      setPicked({ ...picked, botIds: botIds.length > 0 ? botIds : null }),
    openItem: (item: BotItem) => walk.open(item.uid, botRefKey(merged.botOf(item)))
  }
}
