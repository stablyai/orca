import { botMemberSource, type Bot } from '#shared/bot-types'
import type { BotHostUpdates } from '#shared/rpc-contract/bots-params'

/** An older desktop app sends its own copy of Who can ask with a disconnect, which could let back in
 *  someone taken off meanwhile: keep the saved people, less those of the place that goes. */
export function withSavedPeople(saved: Bot, updates: BotHostUpdates): BotHostUpdates {
  const { linearWorkspaces, github, discordServers } = updates
  if (!updates.members || !(linearWorkspaces || github !== undefined || discordServers)) {
    return updates
  }
  const members = saved.members.filter((member) => {
    const { workspaceId } = member
    switch (botMemberSource(member)) {
      case 'linear':
        return (
          !linearWorkspaces ||
          !workspaceId ||
          linearWorkspaces.some((workspace) => workspace.workspaceId === workspaceId)
        )
      case 'github':
        return (
          github !== null && !(workspaceId && github?.removedInstallationIds?.includes(workspaceId))
        )
      default:
        // applyBotUpdates drops a Discord server's people with it.
        return true
    }
  })
  return { ...updates, members }
}
