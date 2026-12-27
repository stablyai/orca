import { translate } from '@/i18n/i18n'
import { botRefKey } from '@/lib/bot-hosts'
import { isBotHostDown } from '@/lib/bot-host-views'
import { botSidebarEntryKey } from '../hosts/bot-sidebar-entry-keys'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotGroup, BotGroupRemoteMember } from '../../../../../shared/bots/groups/bot-group'
import { savedRemoteMemberBot } from '../../../../../shared/bots/groups/bot-group-roster'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseRoutableExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { parseRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'

// The members dialog's roster across computers: which hosts a room here can hold, and how a
// group's saved remote members map to and from the catalog's bots.

/** A room here can hold this computer's bots and paired computers' bots, never an SSH host's. */
export function mixable(hostId: ExecutionHostId): boolean {
  const parsed = parseRoutableExecutionHostId(hostId)
  return parsed?.kind === 'local' || parsed?.kind === 'runtime'
}

/**
 * Whether a pick that may span computers can't take this bot. A group only on one paired
 * computer's WSL host lives on that host, so it is made there as before; one mixing that host's bots
 * with any other host's would ask them by agent mail, which has no identity through that computer's
 * relay yet. A picked member stays toggleable so it can always be removed.
 */
export function blocksPick(
  hostId: ExecutionHostId,
  {
    picked,
    pickHosts,
    roomHere
  }: {
    picked: boolean
    /** The hosts of the bots picked now. */
    pickHosts: ReadonlySet<ExecutionHostId>
    /** The room already lives on this computer (editing a room here). */
    roomHere: boolean
  }
): boolean {
  if (picked) {
    return !mixable(hostId) && !isRelayedWslBotHost(hostId)
  }
  const otherHosts = [...pickHosts].filter((other) => other !== hostId)
  if (isRelayedWslBotHost(hostId)) {
    return roomHere || otherHosts.length > 0
  }
  return !mixable(hostId) || (!roomHere && otherHosts.some(isRelayedWslBotHost))
}

/** Whether this bot host is a paired computer's own WSL host, reached through that computer. */
export function isRelayedWslBotHost(hostId: ExecutionHostId): boolean {
  const parsed = parseRoutableExecutionHostId(hostId)
  return (
    parsed?.kind === 'runtime' && parseRelayedWslHostEnvironmentId(parsed.environmentId) !== null
  )
}

/** The catalog's bots, and any remote member of `group` it doesn't list (its computer is offline or
 *  no longer paired), drawn from what the room saved when it joined. */
export function withUnlistedMembers(bots: readonly Bot[], group: BotGroup | undefined): Bot[] {
  const listed = new Set(bots.map(botRefKey))
  const unlisted = (group?.remoteMembers ?? []).flatMap((member) =>
    listed.has(remoteMemberRefKey(member)) ? [] : [savedRemoteMemberBot(member)]
  )
  return unlisted.length === 0 ? [...bots] : [...bots, ...unlisted]
}

/** The group's members by host-qualified key, local ones first as saved, then remote ones. */
export function groupMemberKeys(group: BotGroup): string[] {
  return [
    ...group.members.map((member) => botRefKey({ hostId: group.hostId, id: member.botId })),
    ...(group.remoteMembers ?? []).map(remoteMemberRefKey)
  ]
}

/** Keyed under the host id the catalog stamps on that computer's bots, so its row is the same. */
function remoteMemberRefKey(member: Pick<BotGroupRemoteMember, 'environmentId' | 'botId'>): string {
  return botRefKey({ hostId: toRuntimeExecutionHostId(member.environmentId), id: member.botId })
}

/** The picked bots on paired computers, as the room here saves them. A member whose computer is
 *  offline isn't listed; it stays unless unpicked, so an edit never drops it silently. */
export function remoteRoster(
  order: readonly string[],
  allBots: readonly Bot[],
  group: BotGroup | undefined
) {
  return order.flatMap((key) => {
    const bot = allBots.find((entry) => botRefKey(entry) === key)
    const parsed = parseRoutableExecutionHostId(bot?.hostId)
    if (bot && parsed?.kind === 'runtime') {
      // Questions go to the bot's own Home Chat, so one that never chatted has nowhere to take them.
      if (!bot.chatSessionId) {
        throw new Error(
          translate(
            'bots.groups.remoteNeedsChat',
            'Open a chat with {{name}} once, then add it to the group.',
            { name: bot.name }
          )
        )
      }
      return [
        {
          environmentId: parsed.environmentId,
          botId: bot.id,
          chatSessionId: bot.chatSessionId,
          name: bot.name,
          avatar: bot.avatar,
          ...(bot.avatarColor ? { avatarColor: bot.avatarColor } : {}),
          ...(bot.avatarOutfit ? { avatarOutfit: bot.avatarOutfit } : {}),
          agent: bot.agent
        }
      ]
    }
    const kept = bot
      ? undefined
      : group?.remoteMembers?.find((member) => remoteMemberRefKey(member) === key)
    return kept
      ? [(({ computer: _computer, joinedAfter: _joinedAfter, ...rest }) => rest)(kept)]
      : []
  })
}

// The most bots `bots.groups.create` takes (`botIds` in `BotGroupCreate`).
const FOLDER_DRAFT_MAX_BOTS = 32

/**
 * Resolves a sidebar folder's saved entry keys into an initial new-group roster using the same
 * host-compatibility rules as `BotGroupMembersDialog`. The roster keeps the first bots in folder
 * order up to what `bots.groups.create` accepts, so Create works on a prefilled draft.
 */
export function folderGroupDraftRoster(
  folderKeys: readonly string[],
  availableBots: readonly Bot[],
  canMix: boolean
): { botCount: number; eligibleKeys: string[] } {
  const draft = uncappedFolderGroupDraftRoster(folderKeys, availableBots, canMix)
  if (draft.eligibleKeys.length <= FOLDER_DRAFT_MAX_BOTS) {
    return draft
  }
  const hostOf = (key: string) => availableBots.find((bot) => botRefKey(bot) === key)?.hostId
  const capped = draft.eligibleKeys.slice(0, FOLDER_DRAFT_MAX_BOTS)
  const cappedHosts = new Set(capped.map(hostOf))
  // A room spanning computers needs a local bot, so keep one past the cap in the last slot.
  if (cappedHosts.size > 1 && !cappedHosts.has(LOCAL_EXECUTION_HOST_ID)) {
    const local = draft.eligibleKeys.find((key) => hostOf(key) === LOCAL_EXECUTION_HOST_ID)
    if (local) {
      capped[capped.length - 1] = local
    }
  }
  return { ...draft, eligibleKeys: capped }
}

function uncappedFolderGroupDraftRoster(
  folderKeys: readonly string[],
  availableBots: readonly Bot[],
  canMix: boolean
): { botCount: number; eligibleKeys: string[] } {
  const bySidebarKey = new Map<string, Bot>()
  for (const bot of availableBots) {
    bySidebarKey.set(botSidebarEntryKey(bot), bot)
  }
  const folderBots: Bot[] = []
  const seen = new Set<string>()
  let listedCount = 0
  for (const key of folderKeys) {
    const bot = bySidebarKey.get(key)
    if (!bot) {
      continue
    }
    const refKey = botRefKey(bot)
    if (seen.has(refKey)) {
      continue
    }
    seen.add(refKey)
    listedCount += 1
    // A paired host keeps its cached bots after it goes offline. Those bots can't join a new group.
    // Paused bots on a live host stay eligible.
    if (isBotHostDown(bot.hostId)) {
      continue
    }
    folderBots.push(bot)
  }
  if (folderBots.length === 0) {
    return { botCount: listedCount, eligibleKeys: [] }
  }
  if (!canMix) {
    const byHost = new Map<ExecutionHostId, string[]>()
    for (const bot of folderBots) {
      const keys = byHost.get(bot.hostId) ?? []
      keys.push(botRefKey(bot))
      byHost.set(bot.hostId, keys)
    }
    const clusters = [...byHost.values()]
    return {
      botCount: listedCount,
      eligibleKeys: clusters.find((cluster) => cluster.length >= 2) ?? clusters[0] ?? []
    }
  }
  const clusters: string[][] = []
  let mixableBots: Bot[] | null = null
  const relayedClusters = new Map<ExecutionHostId, string[]>()
  for (const bot of folderBots) {
    if (isRelayedWslBotHost(bot.hostId)) {
      let cluster = relayedClusters.get(bot.hostId)
      if (!cluster) {
        cluster = []
        relayedClusters.set(bot.hostId, cluster)
        clusters.push(cluster)
      }
      cluster.push(botRefKey(bot))
      continue
    }
    if (!mixable(bot.hostId)) {
      continue
    }
    if (!mixableBots) {
      mixableBots = []
      clusters.push([])
    }
    mixableBots.push(bot)
  }
  if (mixableBots) {
    const mixHosts = new Set(mixableBots.map((bot) => bot.hostId))
    let mixKeys = mixableBots.map(botRefKey)
    // A room spanning computers needs a local bot; if none is in the folder, prefer a single paired host with >= 2 bots.
    if (mixHosts.size > 1 && !mixHosts.has(LOCAL_EXECUTION_HOST_ID)) {
      const byHost = new Map<ExecutionHostId, string[]>()
      for (const bot of mixableBots) {
        const keys = byHost.get(bot.hostId) ?? []
        keys.push(botRefKey(bot))
        byHost.set(bot.hostId, keys)
      }
      const singleHostReady = [...byHost.values()].find((keys) => keys.length >= 2)
      // Paired bots on different computers can't share a room without a local bot, so keep none of them.
      mixKeys = singleHostReady ?? []
    }
    const slot = clusters.find((cluster) => cluster.length === 0)
    if (slot) {
      slot.push(...mixKeys)
    }
  }
  const chosen = clusters.find((cluster) => cluster.length >= 2) ?? clusters[0] ?? []
  const chosenBots = chosen.flatMap((key) => {
    const bot = folderBots.find((entry) => botRefKey(entry) === key)
    return bot ? [bot] : []
  })
  const chosenHosts = new Set(chosenBots.map((bot) => bot.hostId))
  // Saving a room that spans computers calls remoteRoster, which needs each paired bot's chat session.
  // A room on one computer does not, so keep a same-host pair even when those chats were never opened.
  if (chosenHosts.size > 1) {
    const savable = chosenBots.filter(
      (bot) => bot.hostId === LOCAL_EXECUTION_HOST_ID || Boolean(bot.chatSessionId)
    )
    if (savable.length >= 2) {
      return { botCount: listedCount, eligibleKeys: savable.map(botRefKey) }
    }
    const byHost = new Map<ExecutionHostId, string[]>()
    for (const bot of mixableBots ?? []) {
      const keys = byHost.get(bot.hostId) ?? []
      keys.push(botRefKey(bot))
      byHost.set(bot.hostId, keys)
    }
    const sameHost = [...byHost.values()].find((keys) => keys.length >= 2)
    if (sameHost) {
      return { botCount: listedCount, eligibleKeys: sameHost }
    }
    const otherCluster = clusters.find((cluster) => cluster.length >= 2 && cluster !== chosen)
    if (otherCluster) {
      return { botCount: listedCount, eligibleKeys: otherCluster }
    }
    return { botCount: listedCount, eligibleKeys: savable.map(botRefKey) }
  }
  return {
    botCount: listedCount,
    eligibleKeys: chosen
  }
}

/** Keeps only `botRefKey` entries present in `bots`, preserving order. */
export function filterListedBotKeys(
  keys: readonly string[] | undefined,
  bots: readonly Bot[]
): string[] {
  if (!keys?.length) {
    return []
  }
  const listed = new Set(bots.map(botRefKey))
  return keys.filter((key) => listed.has(key))
}
