import { useMemo, useSyncExternalStore } from 'react'
import { useBots } from '@/lib/bot-catalog'
import { useLiveBotHostIds } from '@/lib/bot-host-views'
import {
  isBotHostListingHydrated,
  readBotHostListed,
  readBotHostListFailed,
  readBotHostState,
  subscribeToBotChanges
} from '@/lib/bot-catalog-snapshot'
import { botRefKey } from '@/lib/bot-hosts'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { groupMemberKeys } from './bot-group-members-dialog-roster'
import { groupCatalogReady } from './items/bot-items-view-state'

const NO_BOTS: readonly Bot[] = []

/** The group's members; a paired computer's only while connected (its stale read can't be paged), or while it owns the open item (`heldKey`). */
export function useBotGroupMembers(
  group: BotGroup | null,
  heldKey: string | null = null
): readonly Bot[] {
  const bots = useBots(group !== null, 'roster')
  const live = useLiveBotHostIds(Boolean(group?.remoteMembers?.length))
  return useMemo(() => {
    if (!group) {
      return NO_BOTS
    }
    const byKey = new Map(bots.map((bot) => [botRefKey(bot), bot]))
    return groupMemberKeys(group).flatMap((key) => {
      const bot = byKey.get(key)
      return bot && (bot.hostId === group.hostId || key === heldKey || live.includes(bot.hostId))
        ? [bot]
        : []
    })
  }, [group, bots, live, heldKey])
}

function memberHostSettled(host: ExecutionHostId): boolean {
  const state = readBotHostState(host)
  return state === null
    ? isBotHostListingHydrated()
    : state === 'offline' || readBotHostListed(host) || readBotHostListFailed(host)
}

export function useGroupCatalogReady(group: BotGroup, members: readonly Bot[]): boolean {
  const read = () => groupCatalogReady(group, members, memberHostSettled)
  return useSyncExternalStore(subscribeToBotChanges, read, read)
}
