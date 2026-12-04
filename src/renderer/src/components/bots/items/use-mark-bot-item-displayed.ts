// An open Needs you item is read once you see it: the version a host read of this view landed with, while the
// window is in front. Only that item: opening a bot's list, or another item, reads nothing else.
import { useEffect, useRef } from 'react'
import { useAppStore } from '@/store'
import { readBotItemsSeen } from '@/lib/bot-items-seen'
import {
  applyBotItemMarkEdits,
  isBotItemMarkHostAuthority,
  readBotItemMarkForBot
} from '@/lib/bot-item-marks-for-bot'
import type { BotRef } from '@/lib/bot-hosts'
import type { Bot } from '../../../../../shared/bot-types'
import {
  botItemActivityMarkKey,
  sameBotItemActivityMark
} from '../../../../../shared/bots/bot-item-activity-marks'
import { parseBotItemEventId } from '../../../../../shared/bots/bot-items'
import {
  isBotItemMarkCovered,
  readBotItemMarkPatch
} from '../../../../../shared/bots/bot-item-read-state'
import type { BotItemFreshRead } from './use-bot-item-view'

function attended(): boolean {
  return document.visibilityState === 'visible' && document.hasFocus()
}

/**
 * Marks the shown version of the item read: the newest event by anyone but its owner, from a read this view
 * sent. Each version once per view, so a later Unread of it stays; a version the bot's cursor already reads
 * writes nothing. A version that lands while the window is behind others is read when you come back to it.
 */
export function useMarkBotItemDisplayed(
  bot: BotRef & Pick<Bot, 'itemsSeen'>,
  uid: string,
  freshRead: BotItemFreshRead | null
): void {
  const key = botItemActivityMarkKey(bot.hostId, bot.id, uid)
  /** Per item, the newest version this view handled. */
  const observed = useRef(new Map<string, number>())
  /** A version that landed while the window was behind, read once it is in front again. */
  const deferred = useRef<{ key: string; read: BotItemFreshRead } | null>(null)
  const botRef = useRef(bot)
  useEffect(() => {
    botRef.current = bot
  })

  useEffect(() => {
    const handle = (read: BotItemFreshRead): void => {
      const { item } = read
      const ol = parseBotItemEventId(item.othersLastEventId) ?? 0
      if (ol <= (observed.current.get(key) ?? 0)) {
        return
      }
      // First, always: a later Unread of this version is never read over again by this view.
      observed.current.set(key, ol)
      const current = botRef.current
      const mark = isBotItemMarkHostAuthority(current.hostId)
        ? readBotItemMarkForBot(current, uid)
        : useAppStore.getState().botItemActivityMarks[key]
      if (isBotItemMarkCovered(ol, readBotItemsSeen(current), mark)) {
        return
      }
      const next = readBotItemMarkPatch(mark, item)
      if (next !== null && !sameBotItemActivityMark(mark, next)) {
        applyBotItemMarkEdits({ [key]: next })
      }
    }
    const take = (read: BotItemFreshRead | null): void => {
      if (
        read === null ||
        read.key !== key ||
        read.item.uid !== uid ||
        read.item.owner.botId !== bot.id ||
        // Live items only: a snoozed or stale one still needs you, a closed one doesn't.
        read.item.status !== 'needs_you'
      ) {
        // The item gone (no read) or no longer live: a version waiting for the window is no longer the item.
        if (read === null || read.key === key) {
          deferred.current = null
        }
        return
      }
      if (attended()) {
        deferred.current = null
        handle(read)
      } else {
        deferred.current = { key, read }
      }
    }
    take(freshRead)
    const onAttend = (): void => {
      const waiting = deferred.current
      if (waiting?.key === key && attended()) {
        deferred.current = null
        handle(waiting.read)
      }
    }
    window.addEventListener('focus', onAttend)
    document.addEventListener('visibilitychange', onAttend)
    return () => {
      window.removeEventListener('focus', onAttend)
      document.removeEventListener('visibilitychange', onAttend)
    }
  }, [key, uid, bot.id, freshRead])

  // Another item, or the view gone: a version waiting for the window is no longer on screen.
  useEffect(
    () => () => {
      deferred.current = null
    },
    [key]
  )
}
