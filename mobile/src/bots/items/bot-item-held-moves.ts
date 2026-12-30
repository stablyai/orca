// An owner's move to an open status, or a snooze, as its item will read, drawn from the tap until the host's
// own copy lands. It stands over one version of the item, which any change the host makes moves past. Only
// for drawing: what decides on the host's word (retiring a kept answer) reads the item itself.
import { useCallback, useMemo, useSyncExternalStore } from 'react'
import type { BotItem, BotItemStatus } from '../../../../src/shared/bots/items/bot-items'
import { createListenerSet } from '../../../../src/shared/collections/listener-set'
import { botItemAskCardKey } from './bot-item-ask-card-drafts'

type Change = Partial<BotItem>
type Held = { version: number; change: Change }

// A held move the host has passed draws nothing, so only the number of items needs a bound.
const MAX_HELD = 200

let held: ReadonlyMap<string, readonly Held[]> = new Map()
const listeners = createListenerSet()

function publish(next: ReadonlyMap<string, readonly Held[]>): void {
  held = next
  listeners.notify()
}

const keyOf = (hostKey: string, item: BotItem): string =>
  botItemAskCardKey(hostKey, item.owner.botId, item.uid)

/** Draws `change` on the items at once, over any other still going; the returned function takes it off. */
export function holdBotItemMove(
  hostKey: string,
  items: readonly BotItem[],
  change: Change
): () => void {
  const mine = items.map(
    (item) => [keyOf(hostKey, item), { version: item.version, change }] as const
  )
  const all = new Map(held)
  for (const [key, move] of mine) {
    const others = all.get(key)?.filter(({ version }) => version === move.version) ?? []
    all.set(key, [...others, move])
  }
  publish(new Map([...all].slice(-MAX_HELD)))
  return () => {
    const left = new Map(held)
    for (const [key, move] of mine) {
      const others = left.get(key)?.filter((entry) => entry !== move) ?? []
      if (others.length > 0) {
        left.set(key, others)
      } else {
        left.delete(key)
      }
    }
    publish(left)
  }
}

/** Whether the move changes the item: its host leaves one already there as it is, its snooze too. */
export const botItemMoves = (item: BotItem, to: BotItemStatus, note?: string): boolean =>
  item.status !== to || (to === 'waiting' && note !== undefined && note !== item.wait?.text)

/** What a move to an open status leaves on an item, as its host writes it: a move also ends a snooze. */
export function botItemStatusChange(to: BotItemStatus, note?: string): Change {
  const now = Date.now()
  return {
    status: to,
    snoozedUntil: null,
    lastActivityAt: now,
    closedAt: null,
    closeNote: null,
    wait: to === 'waiting' && note ? { text: note, at: now } : null
  }
}

/** A close (./needs-you-held-answers) takes the place of any move still drawn on its items. */
export function dropBotItemMoves(hostKey: string, items: readonly BotItem[]): void {
  const left = new Map(held)
  items.forEach((item) => left.delete(keyOf(hostKey, item)))
  if (left.size !== held.size) {
    publish(left)
  }
}

/** Items on `hostKey` with the moves held on them; untouched ones, and a list of them, keep their identity. */
export function useHeldBotItemMoves(hostKey: string) {
  const moves = useSyncExternalStore(listeners.subscribe, () => held)
  const one = useCallback(
    (item: BotItem): BotItem => {
      const mine = moves
        .get(keyOf(hostKey, item))
        ?.filter(({ version }) => version === item.version)
      return mine?.length ? Object.assign({}, item, ...mine.map(({ change }) => change)) : item
    },
    [hostKey, moves]
  )
  return useMemo(
    () => ({
      one,
      all: (items: BotItem[]): BotItem[] => {
        const drawn = items.map(one)
        return drawn.some((item, index) => item !== items[index]) ? drawn : items
      }
    }),
    [one]
  )
}
