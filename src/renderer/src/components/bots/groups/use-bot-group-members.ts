import { useMemo } from 'react'
import { useBots } from '@/lib/bot-catalog'
import { useLiveBotHostIds } from '@/lib/bot-host-views'
import { botRefKey } from '@/lib/bot-hosts'
import type { Bot } from '#shared/bot-types'
import type { BotGroup, BotGroupRemoteMember } from '#shared/bots/groups/bot-group'
import { resolveRemoteMemberInCatalog } from '#shared/bots/groups/bot-group-roster'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'

const NO_BOTS: readonly Bot[] = []
const NO_REMOTE_MEMBERS: readonly BotGroupRemoteMember[] = []

export type BotGroupMemberResolution = {
  members: readonly Bot[]
  /** Remote members this computer cannot currently read (unpaired, unlisted, or host offline). */
  unresolvedRemoteMembers: readonly BotGroupRemoteMember[]
}

/**
 * Resolves a group's readable members on this computer.
 * - Own-host members are matched under `group.hostId`.
 * - Remote members are resolved via `resolveRemoteMemberInCatalog` (exact `environmentId` on the
 *   owning computer; `(botId, chatSessionId)` on another paired desktop) and included while their
 *   host is local, live, or holds the open item (`heldKey`).
 */
export function useBotGroupMemberResolution(
  group: BotGroup | null,
  heldKey: string | null = null
): BotGroupMemberResolution {
  const bots = useBots(group !== null, 'roster')
  const live = useLiveBotHostIds(Boolean(group?.remoteMembers?.length))
  return useMemo(() => {
    if (!group) {
      return { members: NO_BOTS, unresolvedRemoteMembers: NO_REMOTE_MEMBERS }
    }
    const byKey = new Map(bots.map((bot) => [botRefKey(bot), bot]))
    const seen = new Set<string>()
    const members: Bot[] = []
    for (const member of group.members) {
      const key = botRefKey({ hostId: group.hostId, id: member.botId })
      const bot = byKey.get(key)
      if (bot && !seen.has(key)) {
        seen.add(key)
        members.push(bot)
      }
    }
    const unresolvedRemoteMembers: BotGroupRemoteMember[] = []
    for (const remoteMember of group.remoteMembers ?? []) {
      const bot = resolveRemoteMemberInCatalog(group, remoteMember, bots)
      if (!bot) {
        unresolvedRemoteMembers.push(remoteMember)
        continue
      }
      const key = botRefKey(bot)
      const readable =
        bot.hostId === group.hostId ||
        bot.hostId === LOCAL_EXECUTION_HOST_ID ||
        key === heldKey ||
        live.includes(bot.hostId)
      if (readable) {
        if (!seen.has(key)) {
          seen.add(key)
          members.push(bot)
        }
      } else {
        unresolvedRemoteMembers.push(remoteMember)
      }
    }
    return { members, unresolvedRemoteMembers }
  }, [group, bots, live, heldKey])
}

/** The group's members; a paired computer's only while connected (its stale read can't be paged), or while it owns the open item (`heldKey`). */
export function useBotGroupMembers(
  group: BotGroup | null,
  heldKey: string | null = null
): readonly Bot[] {
  return useBotGroupMemberResolution(group, heldKey).members
}
