import type { BotGroup } from '../../../shared/bots/groups/bot-group'

// The group store's tables, and what keeps their records whole across builds.

/** `put` stores no remote members as an empty list; it reads as none. */
export function withoutClearedRoster(group: BotGroup): BotGroup {
  if (group.remoteMembers?.length !== 0) {
    return group
  }
  const { remoteMembers: _cleared, ...rest } = group
  return rest
}
