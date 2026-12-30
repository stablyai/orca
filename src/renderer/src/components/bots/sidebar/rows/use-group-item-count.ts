import { useEffect, useLayoutEffect, useMemo, useSyncExternalStore } from 'react'
import { createListenerSet } from '#shared/collections/listener-set'
import type { Bot } from '#shared/bot-types'
import { botGroupSessionIds, type BotGroup } from '#shared/bots/groups/bot-group'
import { botGroupItemInGroup } from '#shared/bots/groups/bot-group-items-scope'
import { isBotItemSnoozed } from '#shared/bots/items/bot-items'
import { watchBotHostRead } from '@/components/bots/hosts/use-bot-host-read'
import { createNeedsYouItemsRead } from '@/components/bots/hosts/use-bot-needs-you-items'
import {
  readBotHostState,
  readBotItemsNeedingOwner,
  subscribeToBotChanges
} from '@/lib/bot-catalog-snapshot'
import { readBotGroupsOnHost } from '@/lib/bot-group-catalog-snapshot'
import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import { useAppViewExternalStore } from '@/store/retained-views/app-state-view'
import { useShallow } from '@/store/shallow'

// One request per host and bot across mounted rows. Activity must never get a partial list.
type OwnerScope = {
  groups: Map<() => void, string[]>
  sessions?: Set<string>
  unwatch: () => void
}
const scopes = new Map<string, OwnerScope>()
const items = createNeedsYouItemsRead((bot) => {
  const scope = scopes.get(botRefKey(bot))
  if (!scope) {
    return undefined
  }
  if (!scope.sessions) {
    // The sidebar virtualizes rows. Cover this owner's rooms once, independently of the viewport.
    scope.sessions = new Set([...scope.groups.values()].flat())
    for (const group of readBotGroupsOnHost(bot.hostId) ?? []) {
      if (group.members.some((member) => member.botId === bot.id)) {
        for (const id of botGroupSessionIds([group, ...(group.threads ?? [])])) {
          scope.sessions.add(id)
        }
      }
    }
  }
  return scope.sessions
})

function createGroupReaders() {
  const listeners = createListenerSet()
  const stops = new Map<string, () => void>()
  function follow(owners: readonly BotRef[], chats: string[]) {
    const wanted = new Set(owners.map(botRefKey))
    for (const [key, stop] of stops) {
      if (!wanted.has(key)) {
        stop()
        stops.delete(key)
      }
    }
    for (const bot of owners) {
      const key = botRefKey(bot)
      const scope: OwnerScope = scopes.get(key) ?? {
        groups: new Map<() => void, string[]>(),
        unwatch: watchBotHostRead(items, bot, items.kinds, 'failed')
      }
      if (scope.groups.get(listeners.notify) === chats) {
        continue
      }
      scope.groups.set(listeners.notify, chats)
      if (!stops.has(key)) {
        scopes.set(key, scope)
        const close = items.subscribe(bot, listeners.notify)
        stops.set(key, () => {
          close()
          scope.groups.delete(listeners.notify)
          if (!scope.groups.size) {
            scope.unwatch()
            scopes.delete(key)
          }
        })
      }
      if (
        scope.sessions &&
        (items.reading(key) || (items.landed(key) && !items.refreshFailed(key))) &&
        chats.every((id) => scope.sessions?.has(id))
      ) {
        continue
      }
      scope.sessions = undefined
      if (document.visibilityState === 'visible') {
        items.request(bot)
      } else {
        items.noteMissed(bot, null)
      }
    }
  }
  return { follow, subscribe: listeners.subscribe }
}

// Keep items out of folder totals: the member bot already counts them there.
export function useGroupItemCount(group: BotGroup, members: readonly Bot[], now: number): number {
  const chats = useShallow((g: BotGroup) => botGroupSessionIds([g, ...(g.threads ?? [])]))(group)
  const readOwners = useShallow((bots: readonly Bot[]) =>
    chats.length && readBotHostState(group.hostId) === 'live'
      ? bots.filter(
          (bot) =>
            bot.hostId === group.hostId && !bot.paused && (readBotItemsNeedingOwner(bot) ?? 0) > 0
        )
      : []
  )
  const owners = useAppViewExternalStore(subscribeToBotChanges, () => readOwners(members))
  const readers = useMemo(() => createGroupReaders(), [])
  // Acquire before the previous viewport's passive cleanup so a scroll never drops a shared read.
  useLayoutEffect(() => readers.follow(owners, chats), [readers, owners, chats])
  useEffect(() => () => readers.follow([], []), [readers])
  const snapshot = useShallow((bots: readonly Bot[]) =>
    bots.map((bot) => {
      const key = botRefKey(bot)
      return items.landed(key) && !items.refreshFailed(key) ? items.snapshot(key) : null
    })
  )
  const lists = useSyncExternalStore(readers.subscribe, () => snapshot(owners))
  return useMemo(() => {
    if (!lists.length) {
      return 0
    }
    const sessions = new Set(chats)
    let count = 0
    for (const list of lists) {
      for (const item of list?.items ?? []) {
        if (!isBotItemSnoozed(item, now) && botGroupItemInGroup(item, sessions)) {
          count++
        }
      }
    }
    return count
  }, [chats, lists, now])
}
