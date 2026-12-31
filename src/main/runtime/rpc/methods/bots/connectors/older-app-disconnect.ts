import type { BotHostUpdates } from '#shared/rpc-contract/bots-params'

/** An older desktop app sends its own copy of Who can ask with a disconnect, which could let back in
 *  someone taken off meanwhile. The saved people stay; applyBotUpdates clears those of the place. */
export function withoutOlderAppPeople(updates: BotHostUpdates): BotHostUpdates {
  const { members, ...others } = updates
  const { linearWorkspaces, github, discordServers } = others
  return members && (linearWorkspaces || github !== undefined || discordServers) ? others : updates
}
