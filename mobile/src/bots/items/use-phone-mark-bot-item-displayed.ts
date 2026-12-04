// An open Needs you item is read on the phone once you see it: the version a read of its page landed with, while
// the app is in front. Only that item, on its own bot's host record; a version the bot's cursor already reads
// sends nothing.
import { useEffect, useRef } from 'react'
import { AppState } from 'react-native'
import { parseBotItemEventId } from '../../../../src/shared/bots/bot-items'
import { sameBotItemActivityMark } from '../../../../src/shared/bots/bot-item-activity-marks'
import {
  isBotItemMarkCovered,
  readBotItemMarkPatch
} from '../../../../src/shared/bots/bot-item-read-state'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { readHostBotsEntry, useHostBotsEntry } from '../host-bot-store'
import type { PhoneBotItemFreshRead } from './use-phone-bot-item-view'
import {
  phoneBotTakesItemMarks,
  readPhoneBotItemMarks,
  readPhoneBotItemsSeen,
  sendPhoneBotItemMark
} from './phone-bot-item-marks'

/** Marks the landed version of the item read on its owning bot, when the app is active; else once it is. */
export function usePhoneMarkBotItemDisplayed(
  client: RpcClient | null,
  hostKey: string,
  uid: string,
  freshRead: PhoneBotItemFreshRead | null
): void {
  const key = `${hostKey}\n${uid}`
  /** Per item, the newest version this page handled: a later Unread of it is never read over again here. */
  const observed = useRef(new Map<string, number>())
  const deferred = useRef<{ key: string; read: PhoneBotItemFreshRead } | null>(null)
  // The owning bot's record may land after the item (a group page lists its members later): the read waits for it.
  const ownerId = freshRead?.item.owner.botId
  const ownerListed =
    useHostBotsEntry(hostKey)?.bots.some((candidate) => candidate.id === ownerId) ?? false

  useEffect(() => {
    if (!client) {
      return
    }
    const handle = (read: PhoneBotItemFreshRead): void => {
      const { item } = read
      // The owning bot as its host listed it: a group page marks only the member the item belongs to.
      const bot = readHostBotsEntry(hostKey)?.bots.find(
        (candidate) => candidate.id === item.owner.botId
      )
      const ol = parseBotItemEventId(item.othersLastEventId) ?? 0
      if (!bot || ol <= (observed.current.get(key) ?? 0)) {
        return
      }
      observed.current.set(key, ol)
      if (!phoneBotTakesItemMarks(hostKey, bot)) {
        return
      }
      const mark = readPhoneBotItemMarks(hostKey, bot)?.[uid]
      if (isBotItemMarkCovered(ol, readPhoneBotItemsSeen(hostKey, bot), mark)) {
        return
      }
      const next = readBotItemMarkPatch(mark, item)
      if (next !== null && !sameBotItemActivityMark(mark, next)) {
        void sendPhoneBotItemMark(client, hostKey, bot.id, uid, next)
      }
    }
    const take = (read: PhoneBotItemFreshRead | null): void => {
      // Live Needs you items only, and only this page's host and item.
      if (
        read === null ||
        read.hostKey !== hostKey ||
        read.uid !== uid ||
        read.item.uid !== uid ||
        read.item.status !== 'needs_you'
      ) {
        // The item gone (no read) or no longer live: a version waiting for the app is no longer the item.
        if (read === null || (read.hostKey === hostKey && read.uid === uid)) {
          deferred.current = null
        }
        return
      }
      if (AppState.currentState === 'active') {
        deferred.current = null
        handle(read)
      } else {
        deferred.current = { key, read }
      }
    }
    take(freshRead)
    const subscription = AppState.addEventListener('change', (state) => {
      const waiting = deferred.current
      if (state === 'active' && waiting?.key === key) {
        deferred.current = null
        handle(waiting.read)
      }
    })
    return () => subscription.remove()
  }, [client, hostKey, uid, key, freshRead, ownerListed])

  // Another item or host, or the page gone: a version waiting for the app is no longer on screen.
  useEffect(
    () => () => {
      deferred.current = null
    },
    [key]
  )
}
