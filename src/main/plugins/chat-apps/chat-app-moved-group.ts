import { botMemberSource, type BotMember } from '#shared/bot-types'

/** Who can ask, once a group has a new id; null when nobody listed the group. */
export function membersOfMovedGroup(
  members: readonly BotMember[],
  account: string,
  from: string,
  to: string
): BotMember[] | null {
  const isGroup = (member: BotMember, id: string) =>
    botMemberSource(member) === 'plugin' &&
    member.kind === 'group' &&
    member.workspaceId === account &&
    member.id === id
  return members.some((member) => isGroup(member, from))
    ? members
        .filter((member) => !isGroup(member, to))
        .map((member) => (isGroup(member, from) ? { ...member, id: to } : member))
    : null
}
