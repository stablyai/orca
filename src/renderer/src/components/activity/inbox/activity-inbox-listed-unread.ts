// Whether a bot's items you re-marked Unread still count for the rail's dot. A manual Unread stays on an item
// that is snoozed or goes stale (it is Unread again when the item comes back), but such an item has no row, so it
// must not keep the dot lit. Each reader of the bot's items (the rail's pruner, the open inbox) says, from its
// current list, whether a counted row holds one; until its list is current it says "not known yet", which keeps
// the dot lit, as a missing answer does.
import { useId, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { useAppStore } from '@/store'
import { recomputeOn } from '@/lib/recompute-on'
import { useBotItemMarkOverlayVersion } from '@/lib/bot-item-marks-for-bot'
import { botRefKey } from '@/lib/bot-hosts'
import {
  isBotItemReadByReadAll,
  readBotItemReadAllVersion,
  subscribeBotItemReadAll
} from '@/lib/bot-item-read-all-overlay'
import type { Bot } from '../../../../../shared/bot-types'
import { isBotItemMarkUnread } from '../../../../../shared/bots/bot-item-read-state'
import type { BotItemsNeedingYou } from './ActivityInboxBotRows'
import type { BotItemsByBot } from './activity-inbox-bot-item-reads'
import {
  botItemOthersLast,
  readBotItemMark,
  type BotItemActivityMarks
} from './activity-inbox-bot-item-marks'

/** True: a counted row is one you marked Unread. False: none is. Undefined: not known yet. */
export type ListedUnread = boolean | undefined

/** Per bot (`botRefKey`), each reader's answer. */
const answers = new Map<string, Map<string, ListedUnread>>()
const listeners = new Set<() => void>()
let revision = 0

/** Any reader's true; else any reader not knowing yet; else false. A bot no reader holds is not known yet. */
export function readListedUnread(botKey: string): ListedUnread {
  const byOwner = answers.get(botKey)
  if (!byOwner) {
    return undefined
  }
  let unknown = false
  for (const answer of byOwner.values()) {
    if (answer === true) {
      return true
    }
    unknown ||= answer === undefined
  }
  return unknown ? undefined : false
}

function change(botKey: string, apply: (byOwner: Map<string, ListedUnread>) => void): void {
  const before = readListedUnread(botKey)
  const byOwner = answers.get(botKey) ?? new Map<string, ListedUnread>()
  apply(byOwner)
  if (byOwner.size === 0) {
    answers.delete(botKey)
  } else {
    answers.set(botKey, byOwner)
  }
  if (readListedUnread(botKey) !== before) {
    revision += 1
    listeners.forEach((listener) => listener())
  }
}

export function publishListedUnread(owner: string, botKey: string, answer: ListedUnread): void {
  change(botKey, (byOwner) => byOwner.set(owner, answer))
}

/** Drops only this reader's answer for the bot: another reader's stands. */
export function releaseListedUnread(owner: string, botKey: string): void {
  if (answers.get(botKey)?.has(owner)) {
    change(botKey, (byOwner) => byOwner.delete(owner))
  }
}

/** Whether Unread marks light the dot: some bot holding one (`botKeys`, joined by `\u0001`) has it on a counted
 *  row, or its list isn't current yet. */
export function areListedUnreadMarksLit(botKeys: string): boolean {
  return botKeys
    .split('\u0001')
    .some((botKey) => botKey !== '' && readListedUnread(botKey) !== false)
}

export function subscribeListedUnread(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Moves only when some bot's combined answer changes. */
export function readListedUnreadRevision(): number {
  return revision
}

/** One reader's answer for a bot: undefined until its list is current, then whether a counted row is marked Unread.
 *  A Mark all read on its way reads what it covers, so the dot goes out with the rows. */
export function listedUnreadOf(
  state: BotItemsNeedingYou | undefined,
  bot: Bot,
  marks: BotItemActivityMarks
): ListedUnread {
  if (!state?.current || !state.items) {
    return undefined
  }
  const botKey = botRefKey(bot)
  return state.items.some((item) => {
    const ol = botItemOthersLast(item)
    const mark = readBotItemMark(marks, bot, item)
    return (
      ol > 0 &&
      mark?.unread === ol &&
      isBotItemMarkUnread(ol, 0, mark) &&
      !isBotItemReadByReadAll(botKey, item.uid, ol)
    )
  })
}

/**
 * Publishes this reader's answer for each of `botsByKey` from its lists: not known yet from the first commit, then
 * each list's answer as it is current. Unmounting, or a bot leaving, takes back only this reader's answers.
 */
export function useListedUnreadAnswers(
  itemsByBot: BotItemsByBot,
  botsByKey: ReadonlyMap<string, Bot>
): void {
  const owner = useId()
  const marks = useAppStore((s) => s.botItemActivityMarks)
  const overlayVersion = useBotItemMarkOverlayVersion()
  const readAllVersion = useSyncExternalStore(subscribeBotItemReadAll, readBotItemReadAllVersion)
  const answered = useMemo(
    () =>
      recomputeOn([overlayVersion, readAllVersion], () =>
        [...botsByKey].map(
          ([botKey, bot]) => [botKey, listedUnreadOf(itemsByBot.get(botKey), bot, marks)] as const
        )
      ),
    [botsByKey, itemsByBot, marks, overlayVersion, readAllVersion]
  )
  const published = useRef(new Set<string>())
  useLayoutEffect(() => {
    const next = new Set<string>()
    for (const [botKey, answer] of answered) {
      next.add(botKey)
      publishListedUnread(owner, botKey, answer)
    }
    for (const botKey of published.current) {
      if (!next.has(botKey)) {
        releaseListedUnread(owner, botKey)
      }
    }
    published.current = next
  }, [owner, answered])
  useLayoutEffect(
    () => () => {
      for (const botKey of published.current) {
        releaseListedUnread(owner, botKey)
      }
      published.current = new Set()
    },
    [owner]
  )
}

export function resetListedUnreadForTest(): void {
  answers.clear()
  revision = 0
}
