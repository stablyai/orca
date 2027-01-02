import { useMemo, useSyncExternalStore } from 'react'
import {
  isBotHostListingHydrated,
  readBotHostListed,
  readBotHostListFailed,
  readBotHostState,
  subscribeToBotChanges
} from '@/lib/bot-catalog-snapshot'

import { useBots } from '@/lib/bot-catalog'
import { useLiveBotHostIds } from '@/lib/bot-host-views'
import { botRefKey } from '@/lib/bot-hosts'
import type { Bot } from '#shared/bot-types'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import {
  botGroupHostMemberBots,
  resolveRemoteMemberInCatalog
} from '#shared/bots/groups/bot-group-roster'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { groupCatalogReady } from '../items/list/bot-items-view-state'

type BotGroupMemberResolution = {
  members: readonly Bot[]
  /** Some remote member can't be read from this computer now. */
  hasUnresolvedRemotes: boolean
}

const NO_MEMBERS: BotGroupMemberResolution = { members: [], hasUnresolvedRemotes: false }

/** The group's members; a paired computer's only while connected (its stale read can't be paged), or while it owns the open item (`heldKey`). */
export function useBotGroupMemberResolution(
  group: BotGroup | null,
  heldKey: string | null = null
): BotGroupMemberResolution {
  const bots = useBots(group !== null, 'roster')
  const live = useLiveBotHostIds(Boolean(group?.remoteMembers?.length))
  return useMemo(() => {
    if (!group) {
      return NO_MEMBERS
    }
    const own = botGroupHostMemberBots(group, bots)
    if (!group.remoteMembers?.length) {
      return { members: own, hasUnresolvedRemotes: false }
    }
    // The held pairing wins over another one to the same computer, so the open item keeps its owner.
    const held = bots.filter((bot) => botRefKey(bot) === heldKey)
    const reachable = bots.filter(
      (bot) => bot.hostId === LOCAL_EXECUTION_HOST_ID || live.includes(bot.hostId)
    )
    const remote = group.remoteMembers.map(
      (member) =>
        resolveRemoteMemberInCatalog(group, member, held) ??
        resolveRemoteMemberInCatalog(group, member, reachable)
    )
    return {
      members: [...own, ...new Set(remote.filter((bot) => bot !== undefined))],
      hasUnresolvedRemotes: remote.includes(undefined)
    }
  }, [group, bots, live, heldKey])
}

export function useBotGroupMembers(group: BotGroup | null): readonly Bot[] {
  return useBotGroupMemberResolution(group).members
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
