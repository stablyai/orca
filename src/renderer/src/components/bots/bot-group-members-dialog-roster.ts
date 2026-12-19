import { translate } from '@/i18n/i18n'
import { stampBotHost } from '@/lib/bot-catalog-snapshot'
import { botRefKey } from '@/lib/bot-hosts'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup, BotGroupRemoteMember } from '../../../../shared/bots/bot-group'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseRoutableExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import {
  BOT_GROUP_NAME_MAX_LENGTH,
  botGroupNameSuggestion,
  type botGroupMissing
} from '../../../../shared/bots/bot-group-pick'
import { sliceAtCodeUnitLimit } from '../../../../shared/text/surrogate-safe-text-slice'
import { parseRelayedWslHostEnvironmentId } from '../../../../shared/remote-runtime/relay/relayed-wsl-host-id'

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
  const unlisted = (group?.remoteMembers ?? []).flatMap((member): Bot[] =>
    listed.has(remoteMemberRefKey(member))
      ? []
      : [
          stampBotHost(toRuntimeExecutionHostId(member.environmentId), {
            id: member.botId,
            name: member.name,
            hostId: LOCAL_EXECUTION_HOST_ID,
            folder: member.botId,
            folderWorkspaceId: '',
            agent: member.agent,
            avatar: member.avatar,
            ...(member.avatarColor ? { avatarColor: member.avatarColor } : {}),
            ...(member.avatarOutfit ? { avatarOutfit: member.avatarOutfit } : {}),
            paused: false,
            notifications: { needsPermission: false, taskComplete: false, couldNotFinish: false },
            members: [],
            slack: null,
            linear: null,
            github: null,
            chatSessionId: member.chatSessionId,
            createdAt: 0,
            updatedAt: 0
          })
        ]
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

/** The shared suggestion, in this client's words. */
export function suggestGroupName(names: readonly string[]): string | null {
  const suggestion = botGroupNameSuggestion(names)
  if (!suggestion) {
    return null
  }
  const text =
    suggestion.key === 'suggestTwo'
      ? translate('bots.groups.suggestTwo', '{{a}} & {{b}}', suggestion.values)
      : suggestion.key === 'suggestThree'
        ? translate('bots.groups.suggestThree', '{{a}}, {{b}} & {{c}}', suggestion.values)
        : translate('bots.groups.suggestMore', '{{a}}, {{b}} & {{count}} more', suggestion.values)
  return sliceAtCodeUnitLimit(text, BOT_GROUP_NAME_MAX_LENGTH)
}

export function groupMissingText(missing: ReturnType<typeof botGroupMissing>): string | null {
  return missing === 'pickTwo'
    ? translate('bots.groups.pickTwo', 'Pick 2 or more bots')
    : missing === 'pickOne'
      ? translate('bots.groups.pickOne', 'Pick a bot')
      : missing === 'nameIt'
        ? translate('bots.groups.nameIt', 'Name the group')
        : null
}
