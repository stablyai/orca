import type {
  BotGroupTemplate,
  BotGroupTemplateMember
} from '../../shared/bots/bot-group-templates'
import type { BotGroupTeam, BotGroupTeamMember } from '../../shared/bots/bot-group-team-schema'

export function teamMemberDefinition(
  template: BotGroupTemplate,
  member: BotGroupTeamMember
): BotGroupTemplateMember | null {
  return template.members.find((entry) => entry.key === member.key) ?? null
}

export function orderedTeamBotIds(team: BotGroupTeam, template: BotGroupTemplate): string[] {
  const created = team.members.flatMap((member) =>
    member.status === 'created' && member.botId ? [{ key: member.key, botId: member.botId }] : []
  )
  const lead = created.find((member) => member.key === template.leadKey)
  return [
    ...(lead ? [lead.botId] : []),
    ...created.filter((member) => member.key !== template.leadKey).map((member) => member.botId)
  ]
}

export function sameBotOrder(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index])
}
