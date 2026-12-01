import type { BotGroupTeamProvisionDeps } from './bot-group-team-provision-types'

export async function deleteBotGroupTeam(
  deps: BotGroupTeamProvisionDeps,
  teamId: string
): Promise<void> {
  await deps.serializeTeam(teamId, async () => {
    const team = deps.store.get(teamId)
    for (const groupId of team.groupIds) {
      if (deps.readGroup(groupId)) {
        await deps.deleteGroup(groupId)
      }
    }
    deps.store.delete(team.id)
    deps.notify()
  })
}
